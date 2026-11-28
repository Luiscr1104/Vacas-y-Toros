import { useCallback, useEffect, useRef, useState } from 'react';
import type { GroupCommand, GroupView } from '../lib/group-types';
import { audio } from '../lib/audio';
import Icon from './Icon';
import GroupGame from './GroupGame';

class GroupRequestError extends Error {
    constructor(public status: number, message: string) { super(message); }
}

async function request(path: string, body?: unknown, signal?: AbortSignal): Promise<GroupView> {
    const response = await fetch(path, {
        method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
    });
    const data = await response.json();
    if (!response.ok) throw new GroupRequestError(response.status, data.error || 'No pudimos actualizar la sala.');
    return data as GroupView;
}

export default function GroupRoom({ onExit }: { onExit: () => void }) {
    const [room, setRoom] = useState<GroupView | null>(null);
    const [code, setCode] = useState('');
    const [joining, setJoining] = useState(false);
    const [name, setName] = useState('');
    const [capacity, setCapacity] = useState(4);
    const [watchCode, setWatchCode] = useState('');
    const [epoch, setEpoch] = useState(0);
    const [initializing, setInitializing] = useState(true);
    const [busy, setBusy] = useState(false);
    const [offline, setOffline] = useState(false);
    const [terminal, setTerminal] = useState(false);
    const [error, setError] = useState('');
    const [needsRetry, setNeedsRetry] = useState(false);
    const current = useRef<GroupView | null>(null);
    const pending = useRef<GroupCommand | null>(null);
    const locked = useRef(false);
    const mounted = useRef(true);

    useEffect(() => {
        mounted.current = true;
        const initial = new URLSearchParams(window.location.search).get('group')?.toUpperCase() || '';
        setCode(initial);
        setJoining(Boolean(initial));
        setWatchCode(initial);
        if (!initial) setInitializing(false);
        return () => { mounted.current = false; };
    }, []);

    const accept = useCallback((snapshot: GroupView) => {
        if (!mounted.current || (current.current?.code === snapshot.code && current.current.revision > snapshot.revision)) return;
        const previous = current.current;
        if (previous?.phase !== 'playing' && snapshot.phase === 'playing') audio.play('start');
        if (previous?.phase === 'playing' && snapshot.phase === 'finished') audio.play(snapshot.winners.includes(snapshot.you) ? 'win' : 'lost');
        current.current = snapshot;
        setRoom(snapshot);
        setOffline(false);
        setInitializing(false);
        if (pending.current && snapshot.acknowledgedActions.includes(pending.current.actionId)) {
            pending.current = null;
            setNeedsRetry(false);
            setError('');
        }
    }, []);

    useEffect(() => {
        if (!watchCode) return;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let inFlight = false;
        let stopped = false;
        let failures = 0;
        const poll = async () => {
            if (controller.signal.aborted || stopped || inFlight || document.hidden) return;
            inFlight = true;
            try {
                const snapshot = await request(`/api/groups/${encodeURIComponent(watchCode)}`, undefined, controller.signal);
                accept(snapshot);
                failures = 0;
                if (!pending.current) setError('');
                if (snapshot.phase === 'closed' || snapshot.players.find(player => player.id === snapshot.you)?.left) stopped = true;
            } catch (failure) {
                if (controller.signal.aborted) return;
                if (failure instanceof GroupRequestError && [400, 403, 404, 410].includes(failure.status)) {
                    stopped = true;
                    if (failure.status !== 403 || current.current) setError(failure.message);
                    if (current.current) { setTerminal(true); setOffline(true); }
                } else {
                    failures++;
                    setOffline(true);
                    setError(failure instanceof Error ? failure.message : 'Conexión interrumpida.');
                }
                setInitializing(false);
            } finally {
                inFlight = false;
                if (!controller.signal.aborted && !stopped) timer = setTimeout(poll, failures ? Math.min(10000, 1500 * 2 ** failures) : 1800);
            }
        };
        const resume = () => { clearTimeout(timer); if (!document.hidden) void poll(); };
        void poll();
        document.addEventListener('visibilitychange', resume);
        window.addEventListener('online', resume);
        return () => {
            controller.abort(); clearTimeout(timer);
            document.removeEventListener('visibilitychange', resume);
            window.removeEventListener('online', resume);
        };
    }, [watchCode, epoch, accept]);

    const enter = async () => {
        if (locked.current) return;
        locked.current = true; setBusy(true); setError('');
        try {
            const snapshot = await request(joining ? `/api/groups/${encodeURIComponent(code)}` : '/api/groups',
                joining ? { type: 'join', name: name.trim() } : { name: name.trim(), capacity });
            if (!mounted.current) return;
            accept(snapshot);
            const url = new URL(window.location.href);
            url.searchParams.delete('room');
            url.searchParams.set('group', snapshot.code);
            window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
            setWatchCode(snapshot.code); setEpoch(value => value + 1); setTerminal(false);
        } catch (failure) {
            if (mounted.current) setError(failure instanceof Error ? failure.message : 'No pudimos entrar.');
        } finally {
            locked.current = false;
            if (mounted.current) setBusy(false);
        }
    };

    const send = async (type: GroupCommand['type'], value?: string): Promise<boolean> => {
        if (!current.current || locked.current) return false;
        locked.current = true; setBusy(true); setError('');
        const command = pending.current || { type, value, actionId: crypto.randomUUID(), match: current.current.match, round: current.current.round };
        pending.current = command;
        try {
            accept(await request(`/api/groups/${current.current.code}`, command));
            pending.current = null;
            if (mounted.current) setNeedsRetry(false);
            return true;
        } catch (failure) {
            if (current.current?.acknowledgedActions.includes(command.actionId)) {
                pending.current = null;
                if (mounted.current) { setNeedsRetry(false); setError(''); setOffline(false); }
                return true;
            }
            if (mounted.current) {
                setError(failure instanceof Error ? failure.message : 'No pudimos confirmar el envío.');
                if (failure instanceof GroupRequestError && failure.status < 500 && failure.status !== 429) {
                    pending.current = null; setNeedsRetry(false);
                } else { setNeedsRetry(true); setOffline(true); }
            }
            return false;
        } finally {
            locked.current = false;
            if (mounted.current) setBusy(false);
        }
    };

    const leave = async () => {
        if (!room || terminal || room.phase === 'closed' || room.players.find(player => player.id === room.you)?.left) { onExit(); return; }
        if (!window.confirm('¿Salir de la sala grupal? Los demás podrán seguir si quedan al menos dos jugadores.')) return;
        if (pending.current) {
            if (window.confirm('Hay una acción sin confirmar. Si sales, tu plaza se liberará tras 90 segundos sin conexión. ¿Continuar?')) onExit();
        } else if (await send('leave')) onExit();
    };

    return (
        <main className="versus-page">
            <div className="game-topline">
                <button className="text-button" disabled={busy} onClick={() => void leave()}><Icon name="back" size={18} />{room ? 'Salir de la sala' : 'Volver al rancho'}</button>
                <span className="mode-pill"><Icon name="users" size={17} /> SALA GRUPAL · 2–4</span>
            </div>
            {initializing ? <section className="duel-loading paper-card" role="status"><h1>Buscando tu lugar en el rancho…</h1></section> : room ? <>
                {error && <div className="duel-notice" role="alert"><span>{error}</span>{needsRetry && <button className="text-button" disabled={busy} onClick={() => { if (pending.current) void send(pending.current.type, pending.current.value); }}>Reintentar envío</button>}</div>}
                <GroupGame room={room} busy={busy || needsRetry} offline={offline || terminal} onAction={send} />
            </> : <section className="duel-lobby paper-card" aria-labelledby="group-lobby-title">
                <Icon name="users" size={42} />
                <span className="eyebrow">UN MISTERIO. HASTA CUATRO DETECTIVES.</span>
                <h1 id="group-lobby-title">{joining ? '¡Tu grupo te espera!' : 'El misterio se juega en compañía.'}</h1>
                <p>Un código común, pistas privadas y un intento por ronda. Si acertáis en la misma ronda, compartís la victoria.</p>
                <div className="duel-tabs" aria-label="Tipo de entrada">
                    <button type="button" aria-pressed={!joining} disabled={busy} onClick={() => setJoining(false)}>Crear sala grupal</button>
                    <button type="button" aria-pressed={joining} disabled={busy} onClick={() => setJoining(true)}>Entrar con código</button>
                </div>
                <form className="duel-lobby-form" onSubmit={event => { event.preventDefault(); void enter(); }}>
                    <label htmlFor="group-name">¿Cómo te llamamos?</label>
                    <input id="group-name" required maxLength={15} autoComplete="nickname" disabled={busy} value={name} onChange={event => setName(event.target.value)} placeholder="Tu apodo de detective" />
                    {joining ? <>
                        <label htmlFor="group-code">Código de la sala</label>
                        <input id="group-code" className="room-code-input" required minLength={8} maxLength={8} disabled={busy} value={code} onChange={event => setCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))} />
                    </> : <>
                        <label htmlFor="group-capacity">Capacidad de la sala</label>
                        <select id="group-capacity" disabled={busy} value={capacity} onChange={event => setCapacity(Number(event.target.value))}>
                            {[2, 3, 4].map(count => <option key={count} value={count}>{count} jugadores</option>)}
                        </select>
                    </>}
                    {error && <p className="duel-error" role="alert">{error}</p>}
                    <button className="ranch-button primary" disabled={busy || !name.trim() || (joining && code.length !== 8)}>{busy ? 'Preparando…' : joining ? 'Entrar a la sala' : 'Crear sala e invitar'} <Icon name="arrow" /></button>
                </form>
                <p className="fine-print">Sin cuentas. Usa dispositivos o perfiles de navegador distintos para cada persona. La sesión se conserva en este navegador.</p>
            </section>}
        </main>
    );
}

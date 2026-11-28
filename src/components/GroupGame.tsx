import { useEffect, useState } from 'react';
import type { GroupCommand, GroupView } from '../lib/group-types';
import { validateGuess } from '../lib/game';
import NumericEntry from './NumericEntry';
import GuessHistory from './GuessHistory';
import Icon from './Icon';
import Mascot from './Mascot';

interface Props {
    room: GroupView;
    busy: boolean;
    offline: boolean;
    onAction: (type: GroupCommand['type'], value?: string) => Promise<boolean>;
}

export default function GroupGame({ room, busy, offline, onAction }: Props) {
    const [input, setInput] = useState('');
    const [error, setError] = useState('');
    const [shareMessage, setShareMessage] = useState('');
    const [scratchpad, setScratchpad] = useState<string[]>([]);
    const [now, setNow] = useState(room.serverNow);
    const me = room.players.find(player => player.id === room.you)!;
    const active = room.players.filter(player => !player.left);
    const host = room.host === room.you;
    const remaining = room.deadline ? Math.max(0, Math.ceil((room.deadline - now) / 1000)) : 0;
    const canGuess = room.phase === 'playing' && !me.left && !room.pendingGuess && !busy && !offline && remaining > 0;
    const disabled = busy || offline || me.left;
    const winners = room.players.filter(player => room.winners.includes(player.id));
    const shareUrl = typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}?group=${room.code}` : '';

    useEffect(() => {
        const received = Date.now();
        setNow(room.serverNow);
        const timer = setInterval(() => setNow(room.serverNow + Date.now() - received), 250);
        return () => clearInterval(timer);
    }, [room.serverNow]);
    useEffect(() => { setInput(''); setError(''); }, [room.match, room.round, room.pendingGuess]);
    useEffect(() => { setScratchpad([]); }, [room.match]);

    const copy = async () => {
        try { await navigator.clipboard.writeText(shareUrl); setShareMessage('¡Enlace copiado!'); }
        catch { setShareMessage('Selecciona el enlace de abajo y cópialo.'); }
    };
    const submit = async () => {
        if (!canGuess) return;
        const invalid = validateGuess(input);
        if (invalid) { setError(invalid); return; }
        if (room.guesses.some(guess => guess.number === input)) { setError('Ya probaste ese número. Prueba otra idea.'); return; }
        setError('');
        if (await onAction('guess', input)) setInput('');
    };

    return <>
        <section className="duel-heading">
            <div><span className="eyebrow">SALA {room.code} · PARTIDA {room.match} · {active.length}/{room.capacity} JUGADORES</span><h1>{room.phase === 'waiting' ? 'Reúne a tus detectives.' : room.phase === 'playing' ? 'Un código para todo el grupo.' : 'Un misterio para recordar.'}</h1></div>
            <div className={`connection-label ${offline ? 'disconnected' : ''}`} role="status"><span className="status-dot" />{offline ? 'Reconectando…' : 'Sala sincronizada'}</div>
        </section>
        <section className="duel-players group-players" aria-label="Jugadores y marcador">
            {room.players.map((player, index) => <div key={player.id} className={`duel-player ${room.winners.includes(player.id) ? 'active-player' : ''}`}>
                <Mascot animal={index % 2 ? 'bull' : 'cow'} happy={room.winners.includes(player.id)} />
                <div><strong>{player.name}{player.id === room.you ? ' (tú)' : ''}</strong>
                    <span>{player.left ? 'Fuera de la partida' : now - player.lastSeenAt > 15000 ? 'Sin señal · puede volver' : room.phase === 'waiting' ? player.ready ? 'Listo ✓' : 'Preparándose' : room.phase === 'playing' ? player.submitted ? 'Intento enviado ✓' : 'Está pensando…' : 'En el rancho'}{room.host === player.id ? ' · Anfitrión' : ''}</span>
                </div>
                <b className="duel-wins" aria-label={`${player.wins} partidas ganadas`}>{player.wins}</b>
            </div>)}
        </section>
        {me.left && <div className="duel-notice" role="status">Ya no participas en esta partida. Vuelve al rancho para crear o buscar otra sala.</div>}
        {room.phase === 'waiting' && !me.left && <section className="invite-card paper-card">
            <span className="eyebrow">DE DOS A {room.capacity} CABEZAS PENSANDO</span>
            <h2>Invita al grupo y ponte listo.</h2>
            <p>No hace falta llenar la sala. El anfitrión puede empezar con al menos dos personas y todas listas.</p>
            <strong className="invite-code">{room.code}</strong>
            <div className="invite-actions">
                <button className="text-button" onClick={() => void copy()}>Copiar enlace <Icon name="arrow" size={18} /></button>
                <button className="ranch-button primary" disabled={disabled || me.ready} onClick={() => void onAction('ready')}>{me.ready ? 'Estás listo ✓' : 'Estoy listo'}</button>
                {host && <button className="ranch-button primary" disabled={disabled || active.length < 2 || !active.every(player => player.ready)} onClick={() => void onAction('start')}>Comenzar partida <Icon name="arrow" /></button>}
            </div>
            <label className="sr-only" htmlFor="group-invite-url">Enlace de invitación</label>
            <input id="group-invite-url" readOnly value={shareUrl} onFocus={event => event.target.select()} />
            <p className="fine-print" role="status">{shareMessage || (host ? 'Todos deben confirmar que están listos antes de empezar.' : 'El anfitrión iniciará la partida cuando estéis listos.')}</p>
        </section>}
        {room.phase === 'playing' && !me.left && <>
            <div className={`turn-banner ${canGuess ? 'your-turn' : ''}`} role="status">
                <Icon name="clock" size={21} /><strong>Ronda {room.round} · {room.pendingGuess ? 'Intento enviado. Esperando al grupo.' : 'Un intento por persona.'}</strong><span>{remaining} s</span>
            </div>
            <div className="game-layout duel-game-layout">
                <section className="game-board paper-card" aria-labelledby="group-guess-title">
                    <div className="board-heading"><div><span className="eyebrow">EL MISMO SECRETO. TUS PROPIAS PISTAS.</span><h2 id="group-guess-title">¿Qué número se esconde?</h2></div></div>
                    <p className="board-description">Las pistas llegan cuando todos envían o pasan 60 segundos. Si no envías, pierdes el intento de esta ronda.</p>
                    {room.pendingGuess && <p className="ready-stamp" role="status">Tu intento: {room.pendingGuess} · Pistas al cerrar la ronda</p>}
                    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
                        <NumericEntry id="group-guess" label="Tu intento para el código común" value={input} onChange={value => { setInput(value); setError(''); }} disabled={!canGuess} invalid={!!error} feedbackId="group-feedback" />
                        <p id="group-feedback" className={`guess-feedback ${error ? 'has-error' : ''}`} aria-live="polite">{error || (offline ? 'Recuperando conexión. La partida sigue guardada.' : remaining === 0 ? 'Cerrando ronda en el servidor…' : 'Cuatro dígitos únicos; el cero puede ir primero.')}</p>
                        <button className="ranch-button primary check-button" disabled={!canGuess || input.length !== 4}>Enviar intento <Icon name="arrow" /></button>
                    </form>
                    <div className="scratch-card duel-scratch">
                        <div className="section-heading"><h3>Tu libreta privada</h3><span aria-hidden="true">✎</span></div>
                        <p>Estas notas no se comparten y se reinician al recargar.</p>
                        <div className="scratch-digits">{'0123456789'.split('').map(digit => <button key={digit} className={scratchpad.includes(digit) ? 'crossed' : ''} aria-pressed={scratchpad.includes(digit)} aria-label={`${scratchpad.includes(digit) ? 'Recuperar' : 'Descartar'} ${digit}`} onClick={() => setScratchpad(previous => previous.includes(digit) ? previous.filter(item => item !== digit) : [...previous, digit])}>{digit}</button>)}</div>
                    </div>
                </section>
                <aside className="game-sidebar"><GuessHistory title="Tus pistas privadas" guesses={room.guesses} /></aside>
            </div>
        </>}
        {(room.phase === 'finished' || room.phase === 'closed') && <section className="duel-result paper-card">
            <span className="eyebrow">{room.phase === 'finished' ? 'MISTERIO RESUELTO' : 'PARTIDA CERRADA SIN NUEVAS VICTORIAS'}</span>
            <h2>{room.phase === 'closed' ? 'No quedan suficientes detectives.' : winners.length > 1 ? '¡Victoria compartida!' : room.winners.includes(room.you) ? '¡Descifraste el misterio!' : `¡Ganó ${winners[0]?.name}!`}</h2>
            {winners.length > 1 && <p>{winners.map(player => player.name).join(', ')} acertaron en la misma ronda.</p>}
            {room.revealedSecret && <div className="duel-secrets"><div><span>El código común era</span><strong>{room.revealedSecret}</strong></div></div>}
            {room.phase === 'finished' && !me.left && (host
                ? <button className="ranch-button primary" disabled={disabled} onClick={() => void onAction('rematch')}>Preparar otra partida <Icon name="arrow" /></button>
                : <p>El anfitrión puede preparar otra partida. Conservaréis las victorias y volveréis a confirmar que estáis listos.</p>)}
            <GuessHistory title="Tus pistas privadas" guesses={room.guesses} />
            <p className="fine-print">El marcador se conserva en esta sala. No se mezcla con el ranking individual ni con los duelos.</p>
        </section>}
        <p className="duel-expiry fine-print">Sin señal durante 90 segundos: se libera tu plaza. Si quedan menos de dos durante la partida, se cierra sin premiar el abandono. La sala caduca tras 30 minutos sin actividad y dura como máximo 24 horas.</p>
    </>;
}

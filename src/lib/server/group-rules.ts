import { randomInt, randomUUID } from 'node:crypto';
import type { Guess } from '../game.ts';
import { evaluateGuess, validateGuess } from '../game.ts';
import type { GroupCommand, GroupPhase, GroupView } from '../group-types.ts';
import { ABANDON_MS, DuelError, hashCredential, newRoomCode, ROOM_IDLE_MS, ROOM_MAX_MS, validateName } from './duel-rules.ts';

export const GROUP_ROUND_MS = 60_000;

interface GroupPlayer {
    id: string;
    credentialHash: string;
    name: string;
    ready: boolean;
    pending: string | null;
    guesses: Guess[];
    wins: number;
    left: boolean;
    lastSeenAt: Date;
}

export interface GroupRoom {
    _id: string;
    revision: number;
    capacity: number;
    phase: GroupPhase;
    host: string | null;
    players: GroupPlayer[];
    secret: string | null;
    match: number;
    round: number;
    deadline: Date | null;
    winners: string[];
    actions: { id: string; actor: string; fingerprint: string }[];
    createdAt: Date;
    expiresAt: Date;
}

export function groupPlayer(room: GroupRoom, hash: string) {
    const player = room.players.find(item => item.credentialHash === hash);
    if (!player) throw new DuelError(403, 'Entra a la sala con tu apodo para jugar.');
    return player;
}

export function assertGroupActive(room: GroupRoom, now: Date) {
    if (room.expiresAt <= now) throw new DuelError(410, 'Esta sala caducó. Crea otra sala grupal.');
}

export function createGroupRoom(hash: string, name: string, capacity: unknown, now: Date): GroupRoom {
    if (![2, 3, 4].includes(capacity as number)) throw new DuelError(400, 'Elige una capacidad de 2, 3 o 4 jugadores.');
    const player = newPlayer(hash, name, now);
    return {
        _id: newRoomCode(), revision: 0, capacity: capacity as number, phase: 'waiting', host: player.id,
        players: [player], secret: null, match: 1, round: 1, deadline: null, winners: [], actions: [],
        createdAt: now, expiresAt: new Date(now.getTime() + ROOM_IDLE_MS),
    };
}

function newPlayer(hash: string, name: string, now: Date): GroupPlayer {
    return { id: randomUUID(), credentialHash: hash, name: validateName(name), ready: false, pending: null, guesses: [], wins: 0, left: false, lastSeenAt: now };
}

export function touchGroup(room: GroupRoom, now: Date) {
    room.expiresAt = new Date(Math.min(now.getTime() + ROOM_IDLE_MS, room.createdAt.getTime() + ROOM_MAX_MS));
}

/** Called only within an authorized, atomic store transition. No background timer is required. */
export function advanceGroup(room: GroupRoom, now: Date) {
    for (const player of room.players) {
        if (!player.left && now.getTime() - player.lastSeenAt.getTime() >= ABANDON_MS) {
            player.left = true;
            player.ready = false;
        }
    }
    const active = room.players.filter(player => !player.left);
    if (!active.some(player => player.id === room.host)) room.host = active[0]?.id ?? null;
    if (!active.length || (room.phase === 'playing' && active.length < 2)) {
        room.phase = 'closed';
        room.deadline = null;
        // No victories are awarded for abandonment.
        return;
    }
    if (room.phase !== 'playing') return;
    if (room.deadline!.getTime() > now.getTime() && active.some(player => player.pending === null)) return;
    for (const player of active) {
        if (player.pending !== null) {
            const result = evaluateGuess(player.pending, room.secret!);
            player.guesses.push({ number: player.pending, ...result });
            if (result.bulls === 4) room.winners.push(player.id);
        }
        player.pending = null;
    }
    if (room.winners.length) {
        room.phase = 'finished';
        room.deadline = null;
        for (const player of active) if (room.winners.includes(player.id)) player.wins++;
    } else {
        room.round++;
        // Resume at the current server time rather than replaying unattended rounds.
        room.deadline = new Date(now.getTime() + GROUP_ROUND_MS);
    }
}

export function joinGroup(room: GroupRoom, hash: string, name: string, now: Date) {
    const existing = room.players.find(player => player.credentialHash === hash && !player.left);
    if (existing) return;
    if (room.phase !== 'waiting' || room.players.filter(player => !player.left).length >= room.capacity) {
        throw new DuelError(409, 'Esta sala está llena o la partida ya comenzó.');
    }
    room.players = room.players.filter(player => !player.left);
    room.players.push(newPlayer(hash, name, now));
}

export function parseGroupCommand(data: Record<string, unknown>): GroupCommand {
    if (!['ready', 'start', 'guess', 'rematch', 'leave'].includes(String(data.type)) ||
        typeof data.actionId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.actionId) ||
        !Number.isSafeInteger(data.match) || Number(data.match) < 1 ||
        !Number.isSafeInteger(data.round) || Number(data.round) < 1) {
        throw new DuelError(400, 'Acción inválida. Actualiza la sala.');
    }
    if (data.type === 'guess' && (typeof data.value !== 'string' || validateGuess(data.value))) {
        throw new DuelError(400, 'Usa cuatro dígitos diferentes, del 0 al 9.');
    }
    return { type: data.type as GroupCommand['type'], actionId: data.actionId, match: Number(data.match), round: Number(data.round), value: typeof data.value === 'string' ? data.value : undefined };
}

export function applyGroupCommand(room: GroupRoom, hash: string, command: GroupCommand, now: Date) {
    const player = groupPlayer(room, hash);
    const fingerprint = hashCredential(JSON.stringify([command.type, command.match, command.round, command.value]));
    const previous = room.actions.find(action => action.id === command.actionId && action.actor === player.id);
    if (previous) {
        if (previous.fingerprint !== fingerprint) throw new DuelError(409, 'No reutilices una acción para otra jugada.');
        return;
    }
    if (player.left || room.phase === 'closed') throw new DuelError(409, 'Ya no participas en esta sala.');
    if (command.match !== room.match || command.round !== room.round) throw new DuelError(409, 'La ronda cambió. Actualiza la sala antes de jugar.');
    switch (command.type) {
        case 'ready':
            if (room.phase !== 'waiting') throw new DuelError(409, 'La partida ya comenzó.');
            player.ready = true;
            break;
        case 'start': {
            const active = room.players.filter(item => !item.left);
            if (room.phase !== 'waiting' || room.host !== player.id || active.length < 2 || !active.every(item => item.ready)) {
                throw new DuelError(409, 'Solo el anfitrión puede iniciar, con al menos dos jugadores y todos listos.');
            }
            const digits = '0123456789'.split('');
            room.secret = Array.from({ length: 4 }, () => digits.splice(randomInt(digits.length), 1)[0]).join('');
            room.phase = 'playing';
            room.deadline = new Date(now.getTime() + GROUP_ROUND_MS);
            break;
        }
        case 'guess':
            if (room.phase !== 'playing' || player.pending !== null) throw new DuelError(409, 'Ya enviaste tu intento o la partida terminó.');
            if (!command.value || validateGuess(command.value)) throw new DuelError(400, 'Usa cuatro dígitos diferentes.');
            if (player.guesses.some(guess => guess.number === command.value)) throw new DuelError(409, 'Ya probaste ese número. Prueba otra idea.');
            player.pending = command.value;
            advanceGroup(room, now);
            break;
        case 'rematch':
            if (room.phase !== 'finished' || room.host !== player.id) throw new DuelError(409, 'Solo el anfitrión puede preparar otra partida al terminar.');
            room.match++;
            room.round = 1;
            room.phase = 'waiting';
            room.secret = null;
            room.winners = [];
            room.players = room.players.filter(item => !item.left);
            room.players.forEach(item => { item.ready = false; item.pending = null; item.guesses = []; });
            break;
        case 'leave':
            player.left = true;
            player.ready = false;
            advanceGroup(room, now);
            break;
    }
    room.actions.push({ id: command.actionId, actor: player.id, fingerprint });
    room.actions = room.actions.slice(-64);
}

export function groupView(room: GroupRoom, hash: string, now: Date): GroupView {
    const me = groupPlayer(room, hash);
    return {
        code: room._id, revision: room.revision, capacity: room.capacity, phase: room.phase, host: room.host,
        you: me.id, match: room.match, round: room.round, deadline: room.deadline?.getTime() ?? null,
        players: room.players.map(player => ({
            id: player.id, name: player.name, ready: player.ready, submitted: player.pending !== null,
            wins: player.wins, left: player.left, lastSeenAt: player.lastSeenAt.getTime(),
        })),
        guesses: me.guesses, pendingGuess: me.pending, winners: room.winners,
        revealedSecret: ['finished', 'closed'].includes(room.phase) ? room.secret : null,
        acknowledgedActions: room.actions.filter(action => action.actor === me.id).map(action => action.id),
        expiresAt: room.expiresAt.getTime(), serverNow: now.getTime(),
    };
}

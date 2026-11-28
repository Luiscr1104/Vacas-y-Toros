import type { Guess } from './game';

export type GroupPhase = 'waiting' | 'playing' | 'finished' | 'closed';
export type GroupAction = 'ready' | 'start' | 'guess' | 'rematch' | 'leave';

export interface GroupCommand {
    type: GroupAction;
    actionId: string;
    match: number;
    round: number;
    value?: string;
}

/** No other player's attempts, clues, pending values or credentials cross this boundary. */
export interface GroupView {
    code: string;
    revision: number;
    capacity: number;
    phase: GroupPhase;
    host: string | null;
    you: string;
    match: number;
    round: number;
    deadline: number | null;
    players: {
        id: string;
        name: string;
        ready: boolean;
        submitted: boolean;
        wins: number;
        left: boolean;
        lastSeenAt: number;
    }[];
    guesses: Guess[];
    pendingGuess: string | null;
    winners: string[];
    revealedSecret: string | null;
    acknowledgedActions: string[];
    expiresAt: number;
    serverNow: number;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
    advanceGroup, applyGroupCommand, assertGroupActive, createGroupRoom,
    groupView, joinGroup, parseGroupCommand, GROUP_ROUND_MS,
} from '../src/lib/server/group-rules.ts';
import { hashCredential, ROOM_IDLE_MS } from '../src/lib/server/duel-rules.ts';

const hashes = ['host', 'second', 'third', 'fourth', 'outsider'].map(hashCredential);
const now = new Date('2026-11-28T12:00:00Z');
const later = seconds => new Date(now.getTime() + seconds * 1000);
const command = (room, type, value) => ({ type, value, match: room.match, round: room.round, actionId: randomUUID() });
function act(room, index, type, value, at = now) {
    advanceGroup(room, at);
    applyGroupCommand(room, hashes[index], command(room, type, value), at);
}
function setup(count = 4, capacity = count) {
    const room = createGroupRoom(hashes[0], 'Detective 1', capacity, now);
    for (let i = 1; i < count; i++) joinGroup(room, hashes[i], `Detective ${i + 1}`, now);
    return room;
}
function playing(count = 4) {
    const room = setup(count);
    for (let i = 0; i < count; i++) act(room, i, 'ready');
    act(room, 0, 'start');
    room.secret = '0123';
    return room;
}

test('capacity is validated and all supported group sizes can start', () => {
    for (const capacity of [null, undefined, '4', 1, 5, 2.5]) {
        assert.throws(() => createGroupRoom(hashes[0], 'Host', capacity, now), { status: 400 });
    }
    for (const count of [2, 3, 4]) {
        const room = setup(count);
        assert.throws(() => joinGroup(room, hashes[4], 'Extra', now), /llena/);
        joinGroup(room, hashes[1], 'Cannot rename', now);
        assert.equal(room.players.length, count);
        assert.equal(playing(count).phase, 'playing');
    }
});

test('only host starts, with two or more ready people, without filling the lobby', () => {
    const room = setup(1, 4);
    act(room, 0, 'ready');
    assert.throws(() => act(room, 0, 'start'), /anfitrión/);
    joinGroup(room, hashes[1], 'Guest', now);
    assert.throws(() => act(room, 0, 'start'), /listos/);
    act(room, 1, 'ready');
    assert.throws(() => act(room, 1, 'start'), /anfitrión/);
    act(room, 0, 'start');
    assert.equal(room.secret.length, 4);
    assert.equal(new Set(room.secret).size, 4);
    assert.equal(room.deadline.getTime(), now.getTime() + GROUP_ROUND_MS);
    assert.throws(() => joinGroup(room, hashes[2], 'Late', now), /comenzó/);
});

test('attempts and clues stay private, even after the match ends', () => {
    const room = playing();
    act(room, 0, 'guess', '4567');
    act(room, 1, 'guess', '0123');
    assert.equal(room.phase, 'playing');
    const view = groupView(room, hashes[2], now);
    assert.equal(view.pendingGuess, null);
    assert.deepEqual(view.guesses, []);
    assert.equal(groupView(room, hashes[0], now).pendingGuess, '4567');
    const serialized = JSON.stringify(view);
    for (const secret of ['0123', '4567', 'credentialHash', 'fingerprint', ...hashes]) assert.ok(!serialized.includes(secret));
    assert.throws(() => groupView(room, hashes[4], now), { status: 403 });
    act(room, 2, 'guess', '6789');
    act(room, 3, 'guess', '9876');
    assert.equal(room.phase, 'finished');
    assert.deepEqual(groupView(room, hashes[0], now).guesses, [{ number: '4567', bulls: 0, cows: 0 }]);
    assert.equal(groupView(room, hashes[0], now).revealedSecret, '0123');
    assert.ok(!JSON.stringify(groupView(room, hashes[0], now)).includes('6789'));
});

test('one attempt per round, no duplicate attempts, no immediate clues', () => {
    const room = playing(2);
    act(room, 0, 'guess', '4567');
    assert.equal(room.players[0].guesses.length, 0);
    assert.throws(() => act(room, 0, 'guess', '6789'), /Ya enviaste/);
    assert.throws(() => act(room, 1, 'guess', '1111'), { status: 400 });
    act(room, 1, 'guess', '9876');
    assert.equal(room.round, 2);
    assert.equal(room.players[0].guesses.length, 1);
    assert.equal(room.players[0].pending, null);
    assert.throws(() => act(room, 0, 'guess', '4567'), /Ya probaste/);
});

test('same-round winners share victory, credited only once on retries', () => {
    const room = playing(3);
    const win = command(room, 'guess', '0123');
    applyGroupCommand(room, hashes[0], win, now);
    act(room, 1, 'guess', '0123');
    act(room, 2, 'guess', '4567');
    assert.equal(room.phase, 'finished');
    assert.deepEqual(room.winners, room.players.slice(0, 2).map(player => player.id));
    assert.deepEqual(room.players.map(player => player.wins), [1, 1, 0]);
    applyGroupCommand(room, hashes[0], win, now);
    assert.deepEqual(room.players.map(player => player.wins), [1, 1, 0]);
    assert.throws(() => applyGroupCommand(room, hashes[0], { ...win, value: '9876' }, now), /reutilices/);
});

test('deadline closes a round, skips non-submitters and never replays unattended rounds', () => {
    const room = playing(3);
    act(room, 0, 'guess', '4567');
    advanceGroup(room, later(59));
    assert.equal(room.round, 1);
    advanceGroup(room, later(60));
    assert.equal(room.round, 2);
    assert.deepEqual(room.players.map(player => player.guesses.length), [1, 0, 0]);
    assert.equal(room.deadline.getTime(), later(120).getTime());
    room.players.forEach(player => { player.lastSeenAt = later(200); });
    advanceGroup(room, later(200));
    assert.equal(room.round, 3);
    assert.equal(room.deadline.getTime(), later(260).getTime());
});

test('deadline victory waits for other players, not for another request from winner', () => {
    const room = playing(2);
    act(room, 0, 'guess', '0123');
    assert.equal(room.winners.length, 0);
    advanceGroup(room, later(60));
    assert.equal(room.phase, 'finished');
    assert.deepEqual(room.winners, [room.players[0].id]);
});

test('abandonments transfer host and do not award an automatic victory', () => {
    const room = playing(4);
    act(room, 0, 'leave');
    assert.equal(room.host, room.players[1].id);
    assert.equal(room.phase, 'playing');
    act(room, 1, 'leave');
    assert.equal(room.phase, 'playing');
    act(room, 2, 'leave');
    assert.equal(room.phase, 'closed');
    assert.deepEqual(room.players.map(player => player.wins), [0, 0, 0, 0]);
    assert.equal(room.winners.length, 0);
});

test('90 seconds without heartbeat removes a player, but 89 seconds permits recovery', () => {
    const room = playing(3);
    room.players[1].lastSeenAt = later(89);
    room.players[2].lastSeenAt = later(89);
    advanceGroup(room, later(89));
    assert.equal(room.players[0].left, false);
    advanceGroup(room, later(90));
    assert.equal(room.players[0].left, true);
    assert.equal(room.host, room.players[1].id);
    assert.equal(room.phase, 'playing');
    assert.throws(() => act(room, 0, 'guess', '0123', later(90)), /participas/);
});

test('rematch resets readiness and secrets, preserves wins and rejects old commands', () => {
    const room = playing(2);
    const stale = command(room, 'guess', '4567');
    act(room, 0, 'guess', '0123');
    act(room, 1, 'guess', '0123');
    assert.throws(() => act(room, 1, 'rematch'), /anfitrión/);
    const rematch = command(room, 'rematch');
    applyGroupCommand(room, hashes[0], rematch, now);
    assert.equal(room.match, 2);
    assert.equal(room.phase, 'waiting');
    assert.equal(room.secret, null);
    assert.ok(room.players.every(player => !player.ready && player.guesses.length === 0 && player.wins === 1));
    applyGroupCommand(room, hashes[0], rematch, now);
    assert.equal(room.match, 2);
    assert.throws(() => applyGroupCommand(room, hashes[0], stale, now), /ronda cambió/);
});

test('commands and expiration are validated', () => {
    const room = setup();
    const valid = command(room, 'guess', '0123');
    assert.equal(parseGroupCommand(valid).value, '0123');
    for (const data of [
        { ...valid, type: 'hack' }, { ...valid, actionId: 'bad' }, { ...valid, match: 0 },
        { ...valid, round: -1 }, { ...valid, value: '1111' }, { ...valid, value: 1234 },
    ]) assert.throws(() => parseGroupCommand(data), { status: 400 });
    assert.throws(() => assertGroupActive(room, new Date(now.getTime() + ROOM_IDLE_MS)), { status: 410 });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { GroupStore } from '../../src/lib/server/group-store.ts';
import { hashCredential, ROOM_IDLE_MS } from '../../src/lib/server/duel-rules.ts';

const hashes = ['host', 'second', 'third', 'fourth', 'outsider'].map(hashCredential);
const command = (view, type, value) => ({ type, value, match: view.match, round: view.round, actionId: randomUUID() });

test('group persistence handles concurrent joins, rounds, deadlines, retries and recovery', { timeout: 180000 }, async t => {
    const mongo = await MongoMemoryServer.create();
    const client = await MongoClient.connect(mongo.getUri());
    try {
        const db = client.db('vyt_group_test');
        const store = new GroupStore(db);
        await store.initialize();
        const start = new Date();
        const later = seconds => new Date(start.getTime() + seconds * 1000);
        let view = await store.create(hashes[0], 'Host', 4, start);
        const code = view.code;
        const joins = await Promise.allSettled(hashes.slice(1).map((hash, index) => store.join(code, hash, `Guest ${index}`, start)));
        assert.equal(joins.filter(result => result.status === 'fulfilled').length, 3);
        const members = [hashes[0], ...hashes.slice(1).filter((_, index) => joins[index].status === 'fulfilled')];
        const outsider = hashes.slice(1).find((_, index) => joins[index].status === 'rejected');
        const stored = await db.collection('group_rooms').findOne({ _id: code });
        assert.equal(stored.players.length, 4);

        await t.test('unauthorized reads do not change room or advance server clock', async () => {
            await assert.rejects(store.read(code, outsider, later(60)), { status: 403 });
            assert.equal((await db.collection('group_rooms').findOne({ _id: code })).revision, stored.revision);
        });
        await Promise.all(members.map(hash => store.act(code, hash, command(view, 'ready'), start)));
        view = await store.act(code, hashes[0], command(view, 'start'), start);
        await db.collection('group_rooms').updateOne({ _id: code }, { $set: { secret: '0123' } });

        await t.test('simultaneous attempts close only once, and all clues remain private', async () => {
            await Promise.all(members.map((hash, index) => store.act(code, hash, command(view, 'guess', ['4567', '5678', '6789', '9876'][index]), later(1))));
            view = await store.read(code, hashes[0], later(2));
            assert.equal(view.round, 2);
            assert.deepEqual(view.guesses, [{ number: '4567', bulls: 0, cows: 0 }]);
            const data = JSON.stringify(view);
            for (const secret of ['0123', '5678', '6789', '9876', 'credentialHash', 'fingerprint', ...members]) assert.ok(!data.includes(secret));
            const recovered = await new GroupStore(db).read(code, members[1], later(2));
            assert.equal(recovered.guesses[0].number, '5678');
        });

        await t.test('late actions are rejected while the expired round is persisted', async () => {
            const late = command(view, 'guess', '0123');
            await assert.rejects(store.act(code, hashes[0], late, later(61)), { status: 409 });
            view = await store.read(code, hashes[0], later(61));
            assert.equal(view.round, 3);
            assert.equal(view.pendingGuess, null);
        });

        await t.test('duplicate requests and concurrent winners award one win per person', async () => {
            const win = command(view, 'guess', '0123');
            const secondWin = command(view, 'guess', '0123');
            await Promise.all([
                store.act(code, members[0], win, later(62)),
                store.act(code, members[0], win, later(62)),
                store.act(code, members[1], secondWin, later(62)),
                store.act(code, members[2], command(view, 'guess', '4567'), later(62)),
                store.act(code, members[3], command(view, 'guess', '4567'), later(62)),
                store.read(code, members[1], later(62)),
            ]);
            view = await new GroupStore(db).read(code, members[0], later(63));
            assert.equal(view.phase, 'finished');
            assert.equal(view.winners.length, 2);
            assert.equal(view.players.reduce((total, player) => total + player.wins, 0), 2);
            await store.act(code, members[0], win, later(63));
            await assert.rejects(store.act(code, members[0], { ...win, value: '9876' }, later(63)), /reutilices/);
            assert.equal(await db.collection('duel_results').countDocuments({}), 0);
        });

        await t.test('lost rematch responses can be retried after match changes', async () => {
            const rematch = command(view, 'rematch');
            view = await store.act(code, hashes[0], rematch, later(64));
            await store.act(code, hashes[0], rematch, later(64));
            view = await store.read(code, hashes[0], later(64));
            assert.equal(view.match, 2);
            assert.equal(view.phase, 'waiting');
            assert.ok(view.players.every(player => !player.ready));
            assert.equal(view.players.reduce((total, player) => total + player.wins, 0), 2);
        });

        await t.test('presence expiry transfers host and a vacated lobby slot can be filled', async () => {
            // Refresh everyone except the host before its 90-second absence expires.
            await Promise.all(members.slice(1).map(hash => store.read(code, hash, later(140))));
            view = await store.read(code, members[1], later(154));
            assert.equal(view.players.find(player => player.id === view.you).left, false);
            assert.equal(view.players.find(player => player.id === view.host).name, stored.players[1].name);
            assert.equal(view.players.filter(player => player.left).length, 1);
            view = await store.join(code, outsider, 'New detective', later(154));
            assert.equal(view.players.filter(player => !player.left).length, 4);
        });

        await t.test('expiration is enforced without waiting for TTL deletion', async () => {
            const fresh = await store.create(hashes[0], 'Host', 2, start);
            await assert.rejects(store.read(fresh.code, hashes[0], new Date(start.getTime() + ROOM_IDLE_MS)), { status: 410 });
        });
    } finally {
        await client.close();
        await mongo.stop();
    }
});

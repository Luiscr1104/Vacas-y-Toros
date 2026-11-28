import type { Db } from 'mongodb';
import type { GroupCommand } from '../group-types.ts';
import getMongoClient from '../mongodb.ts';
import { DuelError } from './duel-rules.ts';
import {
    advanceGroup, applyGroupCommand, assertGroupActive, createGroupRoom, groupPlayer,
    groupView, joinGroup, touchGroup, type GroupRoom,
} from './group-rules.ts';

export class GroupStore {
    private db: Db;
    constructor(db: Db) { this.db = db; }
    private get rooms() { return this.db.collection<GroupRoom>('group_rooms'); }

    async initialize() {
        await this.rooms.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    }

    async create(hash: string, name: string, capacity: unknown, now = new Date()) {
        for (let attempt = 0; attempt < 4; attempt++) {
            const room = createGroupRoom(hash, name, capacity, now);
            try {
                await this.rooms.insertOne(room);
                return groupView(room, hash, now);
            } catch (error) {
                if ((error as { code?: number }).code !== 11000) throw error;
            }
        }
        throw new DuelError(503, 'No pudimos crear la sala. Inténtalo de nuevo.');
    }

    private async mutate(code: string, hash: string, operation: 'read' | 'join' | GroupCommand, name: string, now: Date) {
        for (let attempt = 0; attempt < 16; attempt++) {
            const room = await this.rooms.findOne({ _id: code });
            if (!room) throw new DuelError(404, 'No encontramos esa sala grupal.');
            assertGroupActive(room, now);
            // Unauthorized reads/actions must never advance rounds or update presence.
            if (operation !== 'join') groupPlayer(room, hash);
            advanceGroup(room, now);
            let failure: unknown;
            try {
                if (operation === 'join') joinGroup(room, hash, name, now);
                else if (operation !== 'read') applyGroupCommand(room, hash, operation, now);
            } catch (error) {
                // Persist deadline/presence transitions even when rejecting a late command.
                failure = error;
            }
            if (!failure) {
                const player = groupPlayer(room, hash);
                if (!player.left && room.phase !== 'closed') {
                    player.lastSeenAt = now;
                    touchGroup(room, now);
                }
            }
            const revision = room.revision;
            room.revision++;
            const committed = await this.rooms.replaceOne({ _id: code, revision }, room);
            if (committed.modifiedCount === 1) {
                if (failure) throw failure;
                return groupView(room, hash, now);
            }
        }
        throw new DuelError(409, 'La sala cambió mientras jugabas. Reintenta la misma acción.');
    }

    read(code: string, hash: string, now = new Date()) { return this.mutate(code, hash, 'read', '', now); }
    join(code: string, hash: string, name: string, now = new Date()) { return this.mutate(code, hash, 'join', name, now); }
    act(code: string, hash: string, command: GroupCommand, now = new Date()) { return this.mutate(code, hash, command, '', now); }
}

let storePromise: Promise<GroupStore> | undefined;
export function getGroupStore() {
    storePromise ??= getMongoClient().then(async client => {
        const store = new GroupStore(client.db(process.env.MONGODB_DB || import.meta.env?.MONGODB_DB || 'vacas-y-toros'));
        await store.initialize();
        return store;
    }).catch(error => { storePromise = undefined; throw error; });
    return storePromise;
}

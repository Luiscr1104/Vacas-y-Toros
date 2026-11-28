import type { APIRoute } from 'astro';
import { addressKey, handleDuelRequest, readBody, sessionHash } from '../../../lib/server/duel-http';
import { DuelError, validRoomCode, validateName } from '../../../lib/server/duel-rules';
import { getDuelStore } from '../../../lib/server/duel-store';
import { getGroupStore } from '../../../lib/server/group-store';
import { parseGroupCommand } from '../../../lib/server/group-rules';

function roomCode(code: string | undefined) {
    if (!code || !validRoomCode(code)) throw new DuelError(400, 'El código de sala debe tener 8 letras y números.');
    return code;
}

export const GET: APIRoute = context => handleDuelRequest(async () => {
    const code = roomCode(context.params.code);
    const hash = sessionHash(context);
    await (await getDuelStore()).rateLimit(`group-poll:${hash}`, 90, 60 * 1000);
    return (await getGroupStore()).read(code, hash);
});

export const POST: APIRoute = context => handleDuelRequest(async () => {
    const code = roomCode(context.params.code);
    const data = await readBody(context.request);
    const limits = await getDuelStore();
    if (data.type === 'join') {
        const name = validateName(data.name);
        await limits.rateLimit(`group-join:${addressKey(context)}`, 45, 10 * 60 * 1000);
        return (await getGroupStore()).join(code, sessionHash(context, true), name);
    }
    const command = parseGroupCommand(data);
    const hash = sessionHash(context);
    await limits.rateLimit(`group-action:${hash}`, 100, 60 * 1000);
    return (await getGroupStore()).act(code, hash, command);
});

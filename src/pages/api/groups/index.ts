import type { APIRoute } from 'astro';
import { addressKey, handleDuelRequest, readBody, sessionHash } from '../../../lib/server/duel-http';
import { getDuelStore } from '../../../lib/server/duel-store';
import { getGroupStore } from '../../../lib/server/group-store';
import { validateName } from '../../../lib/server/duel-rules';

export const POST: APIRoute = context => handleDuelRequest(async () => {
    const data = await readBody(context.request);
    const name = validateName(data.name);
    await (await getDuelStore()).rateLimit(`group-create:${addressKey(context)}`, 12, 10 * 60 * 1000);
    return (await getGroupStore()).create(sessionHash(context, true), name, data.capacity);
}, 201);

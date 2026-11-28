import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const baseURL = 'http://127.0.0.1:4322';
const candidates = Array.from({ length: 10000 }, (_, n) => String(n).padStart(4, '0')).filter(value => new Set(value).size === 4);
function clue(guess, secret) {
    let bulls = 0, cows = 0;
    for (let i = 0; i < 4; i++) {
        if (guess[i] === secret[i]) bulls++;
        else if (secret.includes(guess[i])) cows++;
    }
    return { bulls, cows };
}
const action = (room, type, value) => ({ type, value, actionId: randomUUID(), match: room.match, round: room.round });
async function act(context, code, data) {
    const response = await context.request.post(code ? `/api/groups/${code}` : '/api/groups', { headers: { Origin: baseURL }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
}

for (const count of [2, 3, 4]) {
    test(`${count} players use a private group, recover a lost response, tie and rematch`, async ({ browser }, testInfo) => {
        const contexts = [];
        const pages = [];
        const errors = [];
        try {
            for (let i = 0; i < count; i++) {
                const context = await browser.newContext({ baseURL, viewport: i === 1 ? { width: 390, height: 844 } : { width: 1280, height: 960 } });
                contexts.push(context);
                await context.addInitScript(() => localStorage.setItem('vyt-muted', 'true'));
                const page = await context.newPage();
                page.on('pageerror', error => errors.push(error.message));
                pages.push(page);
            }
            const host = pages[0];
            await host.goto('/');
            await host.getByRole('button', { name: 'Sala grupal', exact: true }).click();
            await host.getByLabel('¿Cómo te llamamos?').fill('Detective 1');
            await host.getByLabel('Capacidad de la sala').selectOption(String(count));
            await host.getByRole('button', { name: 'Crear sala e invitar' }).click();
            await expect(host.getByRole('heading', { name: 'Reúne a tus detectives.' })).toBeVisible();
            const code = (await host.locator('.invite-code').textContent()).trim();
            expect(host.url()).toContain(`group=${code}`);
            for (let i = 1; i < count; i++) {
                await pages[i].goto(`/?group=${code}`);
                await pages[i].getByLabel('¿Cómo te llamamos?').fill(`Detective ${i + 1}`);
                await pages[i].getByRole('button', { name: 'Entrar a la sala', exact: true }).click();
                await expect(pages[i].getByRole('heading', { name: 'Reúne a tus detectives.' })).toBeVisible();
            }
            const outsider = await browser.newContext({ baseURL });
            try {
                const full = await outsider.request.post(`/api/groups/${code}`, { headers: { Origin: baseURL }, data: { type: 'join', name: 'Extra' } });
                expect(full.status()).toBe(409);
                expect((await outsider.request.get(`/api/groups/${code}`)).status()).toBe(403);
            } finally { await outsider.close(); }
            await expect(host.getByRole('button', { name: 'Comenzar partida' })).toBeDisabled();
            for (const page of pages) await page.getByRole('button', { name: 'Estoy listo', exact: true }).click();
            await expect(host.getByRole('button', { name: 'Comenzar partida' })).toBeEnabled();
            await host.getByRole('button', { name: 'Comenzar partida' }).click();
            for (const page of pages) await expect(page.getByLabel('Tu intento para el código común')).toBeEnabled();

            await host.getByLabel('Tu intento para el código común').fill('1111');
            await host.getByRole('button', { name: 'Enviar intento' }).click();
            await expect(host.getByText('Cada dígito debe ser diferente.')).toBeVisible();
            let responseLost = false;
            await host.route('**/api/groups/*', async route => {
                if (!responseLost && route.request().method() === 'POST' && route.request().postDataJSON()?.type === 'guess') {
                    responseLost = true;
                    await route.fetch();
                    await expect(host.getByText('Tu intento: 0123 · Pistas al cerrar la ronda')).toBeVisible();
                    await route.abort('failed');
                } else await route.continue();
            });
            await host.getByLabel('Tu intento para el código común').fill('0123');
            await host.getByRole('button', { name: 'Enviar intento' }).click();
            await expect(host.getByText('Tu intento: 0123 · Pistas al cerrar la ronda')).toBeVisible();
            await expect(host.getByRole('button', { name: 'Enviar intento' })).toBeDisabled();
            await expect.poll(() => responseLost).toBe(true);
            await host.reload();
            await expect(host.getByText('Tu intento: 0123 · Pistas al cerrar la ronda')).toBeVisible();
            let state = await (await contexts[1].request.get(`/api/groups/${code}`)).json();
            expect(state.pendingGuess).toBeNull();
            expect(state.guesses).toEqual([]);
            expect(state.revealedSecret).toBeNull();
            expect(JSON.stringify(state)).not.toMatch(/0123|credentialHash|fingerprint/);
            for (const page of pages.slice(1)) {
                await page.getByLabel('Tu intento para el código común').fill('0123');
                await page.getByRole('button', { name: 'Enviar intento' }).click();
            }
            state = await (await contexts[0].request.get(`/api/groups/${code}`)).json();
            // Solve from private clues only; the test never reads the database or server secret.
            let remaining = candidates;
            for (let step = 0; state.phase === 'playing' && step < 20; step++) {
                for (const guess of state.guesses) remaining = remaining.filter(secret => {
                    const result = clue(guess.number, secret);
                    return result.bulls === guess.bulls && result.cows === guess.cows;
                });
                expect(remaining.length).toBeGreaterThan(0);
                await Promise.all(contexts.map(context => act(context, code, action(state, 'guess', remaining[0]))));
                state = await (await contexts[0].request.get(`/api/groups/${code}`)).json();
            }
            expect(state.phase).toBe('finished');
            expect(state.winners).toHaveLength(count);
            expect(state.players.every(player => player.wins === 1)).toBe(true);
            for (const page of pages) await expect(page.getByRole('heading', { name: '¡Victoria compartida!' })).toBeVisible();
            await host.screenshot({ path: testInfo.outputPath(`group-${count}-result.png`), fullPage: true });
            const mobile = pages[1];
            for (const width of [320, 390, 768, 1280]) {
                await mobile.setViewportSize({ width, height: 844 });
                expect(await mobile.evaluate(() => document.documentElement.scrollWidth > innerWidth), `Group overflow at ${width}px`).toBe(false);
            }
            await host.getByRole('button', { name: 'Preparar otra partida' }).click();
            await expect(host.getByRole('heading', { name: 'Reúne a tus detectives.' })).toBeVisible();
            for (const page of pages) await expect(page.getByRole('button', { name: 'Estoy listo', exact: true })).toBeVisible();
            state = await (await contexts[0].request.get(`/api/groups/${code}`)).json();
            expect(state.match).toBe(2);
            expect(state.players.every(player => player.wins === 1 && !player.ready)).toBe(true);
            await contexts[1].setOffline(true);
            await expect(mobile.getByText('Reconectando…', { exact: true })).toBeVisible();
            await contexts[1].setOffline(false);
            await expect(mobile.getByText('Sala sincronizada', { exact: true })).toBeVisible();
            host.once('dialog', dialog => dialog.accept());
            await host.getByRole('button', { name: 'Salir de la sala', exact: true }).click();
            await expect(host.getByRole('button', { name: 'Sala grupal', exact: true })).toBeVisible();
            await expect(pages[1].getByRole('button', { name: 'Comenzar partida' })).toBeVisible();
            const records = await (await contexts[1].request.get('/api/scores?mode=vs')).json();
            expect(records.filter(result => result._id.startsWith(`${code}:`))).toHaveLength(0);
            expect(errors).toEqual([]);
        } finally { await Promise.all(contexts.map(context => context.close())); }
    });
}

test('a partially filled group starts and a server deadline skips a missing attempt', async ({ browser }) => {
    const contexts = await Promise.all([0, 1].map(() => browser.newContext({ baseURL })));
    try {
        const pages = await Promise.all(contexts.map(context => context.newPage()));
        for (const page of pages) await page.goto('/');
        let state = await act(contexts[0], '', { name: 'Host', capacity: 4 });
        const code = state.code;
        await act(contexts[1], code, { type: 'join', name: 'Guest' });
        await Promise.all(contexts.map(context => act(context, code, action(state, 'ready'))));
        state = await act(contexts[0], code, action(state, 'start'));
        expect(state.players).toHaveLength(2);
        for (const page of pages) {
            await page.goto(`/?group=${code}`);
            await expect(page.getByRole('heading', { name: 'Un código para todo el grupo.' })).toBeVisible();
        }
        const late = action(state, 'guess', '9876');
        await act(contexts[0], code, action(state, 'guess', '0123'));
        await expect.poll(async () => {
            state = await (await contexts[0].request.get(`/api/groups/${code}`)).json();
            return state.round > 1 || state.phase === 'finished';
        }, { timeout: 70000, intervals: [1500] }).toBe(true);
        expect(state.guesses).toHaveLength(1);
        const guest = await (await contexts[1].request.get(`/api/groups/${code}`)).json();
        expect(guest.guesses).toEqual([]);
        const rejected = await contexts[1].request.post(`/api/groups/${code}`, { headers: { Origin: baseURL }, data: late });
        expect(rejected.status()).toBe(409);
    } finally { await Promise.all(contexts.map(context => context.close())); }
});

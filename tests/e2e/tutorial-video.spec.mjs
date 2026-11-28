import { test, expect } from '@playwright/test';

test('the cartoon tutorial plays on demand, follows mute and keeps the interactive lesson', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('vyt-muted', 'true'));
    const videoRequests = [];
    page.on('request', request => { if (request.url().endsWith('.mp4')) videoRequests.push(request.url()); });
    await page.goto('/');
    await page.getByRole('button', { name: 'Cómo jugar', exact: true }).click();
    const video = page.getByLabel('Reglas básicas de Vacas y Toros en 12 segundos');
    await expect(video).toBeVisible();
    expect(await video.evaluate(element => ({
        paused: element.paused, muted: element.muted, autoplay: element.autoplay,
        preload: element.preload, controls: element.controls,
    }))).toEqual({ paused: true, muted: true, autoplay: false, preload: 'none', controls: true });
    expect(videoRequests).toHaveLength(0);
    await video.evaluate(element => element.play());
    await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(0);
    expect(await video.evaluate(element => element.duration)).toBeCloseTo(12, 1);
    await page.getByRole('button', { name: 'Activar sonido', exact: true }).click();
    expect(await video.evaluate(element => element.muted)).toBe(false);
    await page.getByRole('button', { name: 'Silenciar sonido', exact: true }).click();
    expect(await video.evaluate(element => element.muted)).toBe(true);
    await video.evaluate(element => {
        element.pause();
        element.currentTime = 7.2;
        element.textTracks[0].mode = 'showing';
    });
    await expect.poll(() => video.evaluate(element => element.textTracks[0].activeCues?.[0]?.text)).toContain('Vaca: dígito correcto');
    await page.getByText('Leer las reglas del video', { exact: true }).click();
    await expect(page.locator('.tutorial-transcript')).toContainText('posición correcta');
    for (const width of [320, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    }
    await page.getByRole('button', { name: 'Probar 1478', exact: true }).click();
    await expect(page.getByText('1 toro', { exact: true })).toBeVisible();
    await expect(page.getByText('1 vaca', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '¡Entendido, a jugar!' }).click();
    await expect(page.getByLabel('Tu intento de cuatro dígitos únicos')).toBeVisible();
    expect(await page.locator('video').count()).toBe(0);
});

test('a failed video never blocks the text lesson or starting a game', async ({ page }) => {
    await page.route('**/videos/tutorial-cartoon.mp4', route => route.abort());
    await page.goto('/');
    await page.getByRole('button', { name: 'Cómo jugar', exact: true }).click();
    // With a nested <source>, Chromium can leave play() pending after a failed download.
    // Assert the visible fallback instead of waiting for that media promise to settle.
    await page.getByLabel('Reglas básicas de Vacas y Toros en 12 segundos').evaluate(element => {
        void element.play().catch(() => {});
    });
    await expect(page.getByRole('status')).toContainText('Puedes seguir con las reglas');
    await page.getByRole('button', { name: 'Ya sé jugar, saltar tutorial' }).click();
    await expect(page.getByLabel('Tu intento de cuatro dígitos únicos')).toBeVisible();
});

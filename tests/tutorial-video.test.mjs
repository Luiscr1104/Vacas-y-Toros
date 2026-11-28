import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { createTutorialAudio, DURATION, FPS, LESSONS, renderTutorialFrame } from '../scripts/lib/tutorial-animation.mjs';
import { evaluateGuess } from '../src/lib/game.ts';

const sprites = { cow: '', cowHappy: '', bull: '', bullHappy: '' };

test('the short cartoon has an uninterrupted 12-second timeline and accurate teaching examples', () => {
    assert.equal(DURATION, 12);
    assert.equal(FPS, 30);
    assert.equal(LESSONS[0].start, 0);
    assert.equal(LESSONS.at(-1).end, DURATION);
    for (let i = 1; i < LESSONS.length; i++) assert.equal(LESSONS[i].start, LESSONS[i - 1].end);
    assert.deepEqual(evaluateGuess('1478', '1234'), { bulls: 1, cows: 1 });
    assert.match(renderTutorialFrame(1, sprites), /Ninguno se repite/);
    assert.match(renderTutorialFrame(4, sprites), /posición correcta/);
    assert.match(renderTutorialFrame(8, sprites), /posición equivocada/);
    assert.match(renderTutorialFrame(12, sprites), /Las pistas solo te dicen cuántos/);
});

test('all 360 frames are deterministic, finite SVG, with real motion', () => {
    for (let frame = 0; frame < DURATION * FPS; frame++) {
        const svg = renderTutorialFrame(frame / FPS, sprites);
        assert.match(svg, /^<svg/);
        assert.ok(!/NaN|Infinity|undefined/.test(svg));
        assert.equal(svg, renderTutorialFrame(frame / FPS, sprites));
    }
    assert.notEqual(renderTutorialFrame(4, sprites), renderTutorialFrame(4.1, sprites));
});

test('the locally synthesized soundtrack is valid, audible, unclipped 12-second PCM', () => {
    const audio = createTutorialAudio();
    assert.equal(audio.toString('ascii', 0, 4), 'RIFF');
    assert.equal(audio.toString('ascii', 8, 12), 'WAVE');
    assert.equal(audio.readUInt32LE(24), 48000);
    assert.equal((audio.length - 44) / 2 / 48000, 12);
    let peak = 0;
    for (let i = 44; i < audio.length; i += 2) peak = Math.max(peak, Math.abs(audio.readInt16LE(i)));
    assert.ok(peak > 1000 && peak < 32767);
});

test('the committed MP4, poster and Spanish captions ship without runtime generation', async () => {
    const movie = await readFile(new URL('../public/videos/tutorial-cartoon.mp4', import.meta.url));
    assert.equal(movie.toString('ascii', 4, 8), 'ftyp');
    assert.ok(movie.length < 5 * 1024 * 1024, 'Keep the short mobile tutorial under 5 MiB');
    assert.ok((await stat(new URL('../public/videos/tutorial-cartoon-poster.jpg', import.meta.url))).size > 0);
    const captions = await readFile(new URL('../public/videos/tutorial-cartoon.es.vtt', import.meta.url), 'utf8');
    assert.ok(captions.startsWith('WEBVTT'));
    assert.match(captions, /Toro: dígito y posición correctos/);
    assert.match(captions, /Vaca: dígito correcto, en otro lugar/);
});

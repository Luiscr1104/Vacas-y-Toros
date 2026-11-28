import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { chromium } from '@playwright/test';
import { createTutorialAudio, DURATION, FPS, HEIGHT, renderTutorialFrame, WIDTH } from './lib/tutorial-animation.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'public/videos');
await mkdir('/tmp/opencode', { recursive: true });
const temporary = await mkdtemp('/tmp/opencode/vyt-tutorial-');
let browser;
let encoder;
try {
    // Reuse the real React artwork, rather than maintaining a second character design.
    const source = await readFile(path.join(root, 'src/components/Mascot.tsx'), 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    } }).outputText;
    const module = { exports: {} };
    new Function('require', 'module', 'exports', compiled)(createRequire(import.meta.url), module, module.exports);
    const sprites = {};
    for (const animal of ['cow', 'bull']) {
        for (const happy of [false, true]) {
            sprites[`${animal}${happy ? 'Happy' : ''}`] = renderToStaticMarkup(
                React.createElement(module.exports.default, { animal, happy }),
            ).replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
        }
    }
    const audioPath = path.join(temporary, 'audio.wav');
    const moviePath = path.join(temporary, 'tutorial-cartoon.mp4');
    await writeFile(audioPath, createTutorialAudio());
    browser = await chromium.launch({
        headless: true,
        ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
    });
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    await page.setContent('<html><body style="margin:0;overflow:hidden"></body></html>');
    await page.evaluate(() => document.fonts.ready);
    const draw = time => page.evaluate(svg => { document.body.innerHTML = svg; }, renderTutorialFrame(time, sprites));
    encoder = spawn('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'image2pipe', '-framerate', String(FPS), '-vcodec', 'png', '-i', 'pipe:0',
        '-i', audioPath, '-map', '0:v:0', '-map', '1:a:0',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '23', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '96k', '-t', String(DURATION), '-movflags', '+faststart', moviePath,
    ], { stdio: ['pipe', 'ignore', 'inherit'] });
    const completed = new Promise((resolve, reject) => {
        encoder.once('error', reject);
        encoder.once('close', code => code === 0 ? resolve() : reject(new Error(`FFmpeg exited with code ${code}.`)));
    });
    // Handle process/pipe errors immediately, including a missing FFmpeg executable.
    let encodingFailure;
    completed.catch(error => { encodingFailure = error; });
    encoder.stdin.on('error', error => { encodingFailure = error; });
    for (let frame = 0; frame < DURATION * FPS; frame++) {
        if (encodingFailure) throw encodingFailure;
        await draw(frame / FPS);
        const png = await page.screenshot({ type: 'png' });
        if (!encoder.stdin.write(png)) await once(encoder.stdin, 'drain');
        if (frame % FPS === 0) console.log(`Rendering tutorial: ${frame / FPS}/${DURATION} s`);
    }
    encoder.stdin.end();
    await completed;
    await mkdir(output, { recursive: true });
    await draw(.95);
    await page.screenshot({ path: path.join(output, 'tutorial-cartoon-poster.jpg'), type: 'jpeg', quality: 85 });
    await rename(moviePath, path.join(output, 'tutorial-cartoon.mp4'));
    console.log('Saved public/videos/tutorial-cartoon.mp4 and tutorial-cartoon-poster.jpg');
} finally {
    if (encoder && encoder.exitCode === null) encoder.kill('SIGTERM');
    await browser?.close();
    await rm(temporary, { recursive: true, force: true });
}

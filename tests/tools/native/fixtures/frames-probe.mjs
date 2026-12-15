// Run by frames.test.ts in a child Node: a small movie drawn by the library on Dawn, its export frames read back, with and without motion blur.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const { installShim } = await import(path.join(root, 'ai/tools/native/shim.mjs'));
const { drawFrames } = await import(path.join(root, 'ai/tools/native/frames.mjs'));
const pixi = await import('pixi.js');
await installShim({ webgpu: await import('webgpu'), canvas: await import('@napi-rs/canvas'), pixi, pageFile: path.join(root, 'tests/films/x.html'), root, canvases: [{ id: 'stage', width: 64, height: 32 }] });
const { Movie } = await import(pathToFileURL(path.join(root, 'dist/index.js')).href);
const movie = new Movie();
await movie.init({
  canvas: document.getElementById('stage'), width: 64, height: 32, duration: 1, frameRate: 10, keepAwake: false, loader: false, background: '#000000',
  composition: { layers: [{ type: 'shape', shape: 'rect', width: 8, height: 32, initial: { x: 4, y: 16, fill: '#ffffff' }, keyframes: [{ at: 0, to: { x: 60 }, duration: 1 }] }] },
});
// the leftmost and rightmost white column of a frame, and how many grey pixels it has
const look = (px, format) => {
  let left = 99, right = -1, grey = 0;
  for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) {
    const i = (y * 64 + x) * 4, v = px[i + (format === 'bgra' ? 2 : 0)];
    if (v > 225) { left = Math.min(left, x); right = Math.max(right, x); } else if (v > 30) grey++;
  }
  return { left, right, grey };
};
const run = async (plan) => { const seen = []; await drawFrames(movie, plan, async (px, format, i) => { seen.push({ i, ...look(px, format) }); }); return seen; };
const plain = await run(movie._exportPlan({}));
const blurred = await run(movie._exportPlan({ motionBlur: { samples: 4, shutter: 0.5 } }));
const ranged = await run(movie._exportPlan({ range: [0.5, 0.8] }));
console.log(JSON.stringify({ plain, blurred, ranged, tickerStarted: movie.app.ticker.started }));
process.exit(0);

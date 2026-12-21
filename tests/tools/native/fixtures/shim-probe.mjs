// Run by shim.test.ts in a child Node (the shim sets process-wide globals, and the command runs in plain Node, not in vitest).
// Prints one JSON object of what it saw.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const out = {};
const step = async (name, fn) => { try { out[name] = await fn(); } catch (e) { out[name] = { error: String(e && e.stack || e) }; } };
const { installShim } = await import(path.join(root, 'ai/tools/native/shim.mjs'));
const pixi = await import('pixi.js');
const api = await installShim({ webgpu: await import('webgpu'), canvas: await import('@napi-rs/canvas'), pixi, pageFile: path.join(root, 'tests/films/x.html'), root, query: 'a=1', canvases: [{ id: 'stage', width: 64, height: 32 }] });
const px = (r, x, y) => { const i = (y * r.width + x) * 4; const d = r.data; return r.format === 'bgra' ? [d[i + 2], d[i + 1], d[i], d[i + 3]] : [d[i], d[i + 1], d[i + 2], d[i + 3]]; };

await step('location', () => ({ href: location.href, search: location.search }));
const app = new pixi.Application();
await step('init', async () => { await app.init({ canvas: document.getElementById('stage'), width: 64, height: 32, background: '#ff0000', preference: 'webgpu', antialias: true }); return app.renderer.name; });
await step('red', async () => { app.renderer.render(app.stage); return px(await api.readCanvasTexture(app.renderer), 10, 10); });
await step('sprite', async () => {
  const png = 'data:image/png;base64,' + (await import('@napi-rs/canvas')).createCanvas(4, 4).getContext('2d').canvas.toBuffer('image/png').toString('base64');
  const c = (await import('@napi-rs/canvas')).createCanvas(4, 4); const g2 = c.getContext('2d'); g2.fillStyle = '#00ff00'; g2.fillRect(0, 0, 4, 4);
  const tex = await pixi.Assets.load({ src: 'data:image/png;base64,' + c.toBuffer('image/png').toString('base64'), loadParser: 'loadTextures' });
  const s = new pixi.Sprite(tex); s.width = 64; s.height = 32; app.stage.addChild(s);
  app.renderer.render(app.stage);
  const r = px(await api.readCanvasTexture(app.renderer), 10, 10); s.destroy(); return r;
});
await step('text', async () => {
  app.renderer.background.color = '#000000';
  const t = new pixi.Text({ text: 'HI', style: { fill: '#ffffff', fontSize: 28 } }); app.stage.addChild(t);
  app.renderer.render(app.stage);
  const r = await api.readCanvasTexture(app.renderer); t.destroy();
  let bright = 0; for (let i = 0; i < r.data.length; i += 4) if (r.data[i] > 200) bright++;
  return bright;
});
await step('canvasTexture', async () => {
  // a 2D canvas as a texture (what a video, a canvas layer and text upload): opaque blue, half-transparent red, an almost transparent white
  app.renderer.background.color = '#000000';
  const c = document.createElement('canvas'); c.width = 64; c.height = 32;
  const g2 = c.getContext('2d');
  g2.fillStyle = '#3366cc'; g2.fillRect(0, 0, 20, 32);
  g2.fillStyle = 'rgba(255, 0, 0, 0.5)'; g2.fillRect(20, 0, 20, 32);
  g2.fillStyle = 'rgba(255, 255, 255, 0.02)'; g2.fillRect(40, 0, 24, 32);
  const s = new pixi.Sprite(pixi.Texture.from(c)); app.stage.addChild(s);
  app.renderer.render(app.stage);
  const r = await api.readCanvasTexture(app.renderer); s.destroy();
  return [px(r, 10, 10), px(r, 30, 10), px(r, 50, 10)];
});
await step('fetchRelative', async () => { const r = await fetch('./assets/bgm.mp3'); return { ok: r.ok, size: (await r.arrayBuffer()).byteLength }; });
await step('fetchRootRelative', async () => { const r = await fetch('/tests/films/assets/bgm.mp3'); return { ok: r.ok, size: (await r.arrayBuffer()).byteLength }; });
await step('fetchMissing', async () => { const r = await fetch('./missing.png'); return { ok: r.ok, status: r.status }; });
await step('fetchBlob', async () => { const u = URL.createObjectURL(new Blob(['abc'])); return await (await fetch(u)).text(); });
await step('bgmSize', () => fs.statSync(path.join(root, 'tests/films/assets/bgm.mp3')).size);
const fontFile = '/System/Library/Fonts/Supplemental/Andale Mono.ttf';
if (fs.existsSync(fontFile)) await step('font', async () => {
  const data = fs.readFileSync(fontFile);
  const f = new FontFace('PeTest', data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)); await f.load(); document.fonts.add(f);
  return api.GlobalFonts.has('PeTest');
});
if (fs.existsSync(fontFile)) await step('pageFonts', async () => {
  const { registerPageFonts } = await import(path.join(root, 'ai/tools/native/shim.mjs'));
  const css = `@font-face { font-family: 'PeCss'; src: url(data:font/ttf;base64,${fs.readFileSync(fontFile).toString('base64')}) format('truetype'); }`;
  const warnings = await registerPageFonts(['https://cdn.jsdelivr.net/npm/pixi-effects@1.9.0/dist/loader.css', '/nope.css'], [css], api);
  return { has: api.GlobalFonts.has('PeCss'), warnings };
});
await step('fontFaceUnloaded', async () => {
  // a FontFace from a URL is loaded only when asked (load(), or the font set): one never loaded is no error, and no rejection goes unhandled
  let unhandled = 0; const count = () => { unhandled++; }; process.on('unhandledRejection', count);
  const f = new FontFace('NeverLoaded', 'url(/no-such-font.ttf)');
  await new Promise((ok) => setTimeout(ok, 300));
  const before = f.status;
  const failed = await f.load().then(() => 'loaded', (e) => e.message);
  await new Promise((ok) => setTimeout(ok, 50));
  process.off('unhandledRejection', count);
  return { before, failed: failed.startsWith('NetworkError'), unhandled };
});
await step('fetchFileUrl', async () => JSON.parse(await (await fetch(new URL('../package.json', 'file://' + path.join(root, 'node_modules/pixi.js/lib/index.mjs')).href)).text()).name === 'pixi.js');
await step('offline', async () => (await new OfflineAudioContext(2, 48000, 48000).startRendering()).length);
await step('again', async () => { try { await installShim({ webgpu: await import('webgpu'), canvas: await import('@napi-rs/canvas'), pixi, pageFile: path.join(root, 'tests/films/y.html'), root }); return 'no error'; } catch (e) { return e.message; } });
out.adapter = api.adapterLabel;
console.log(JSON.stringify(out));
process.exit(0);

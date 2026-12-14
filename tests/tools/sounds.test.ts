// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// `pixi-effects sounds list | fetch`: what the recorded instruments are, and saving the ones a page uses next to it (offline pages).
const root = resolve(__dirname, '../..');
const tiny = join(root, 'tests/audio/assets/tiny-bank/sounds');
const cli = (args: string[], cwd = root) => spawnSync(process.execPath, [join(root, 'ai/tools/pixi-effects.mjs'), ...args], { encoding: 'utf8', cwd, timeout: 180_000 });
const check: any = await import(/* @vite-ignore */ pathToFileURL(join(root, 'ai/tools/check.mjs')).href);
const sounds: any = await import(/* @vite-ignore */ pathToFileURL(join(root, 'ai/tools/sounds.mjs')).href);
const browser = !!check.findChrome() && existsSync(join(root, 'dist/index.js')) && !process.env.SKIP_BROWSER_TESTS;

describe('pixi-effects sounds', () => {
  it('reads the same pixi-effects-sounds version as the library', () => {
    const lib = readFileSync(join(root, 'src/audio/music/sounds.ts'), 'utf8').match(/SOUNDS_VERSION = '([^']+)'/)![1];
    expect(sounds.SOUNDS_VERSION).toBe(lib);
  });

  it('list: the recordings by family with their sizes, filtered by a word, and the total', () => {
    const all = cli(['sounds', 'list', '--from', tiny]);
    expect(all.status).toBe(0);
    expect(all.stdout).toMatch(/keyboard\n\s+acoustic-grand-piano\s+228 KB/);
    expect(all.stdout).toMatch(/kits\n\s+standard\s+211 KB/);
    expect(all.stdout).toMatch(/2 recordings \(1 instrument, 1 kit\), 0\.44 MB · pixi-effects-sounds 1\.0\.0/);
    const piano = cli(['sounds', 'list', 'piano', '--from', tiny]);
    expect(piano.stdout).toContain('acoustic-grand-piano');
    expect(piano.stdout).not.toContain('standard');
    expect(piano.stdout).toMatch(/1 recording \(1 instrument, 0 kits\), 0\.23 MB/);
  });

  it('fetch <names>: saves catalog.json and the files, and says the line for init', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sounds-'));
    const r = cli(['sounds', 'fetch', 'acoustic-grand-piano', 'standard', '--from', tiny, '--out', 'sounds'], dir);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(statSync(join(dir, 'sounds/gm/acoustic-grand-piano.sf3')).size).toBe(statSync(join(tiny, 'gm/acoustic-grand-piano.sf3')).size);
    expect(existsSync(join(dir, 'sounds/kits/standard.sf3'))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'sounds/catalog.json'), 'utf8')).version).toBe('1.0.0');
    expect(r.stdout).toContain('gm/acoustic-grand-piano.sf3');
    expect(r.stdout).toContain("init({ sounds: './sounds/' })");
  });

  it('fetch: an unknown name stops with the nearest one; no name is a usage error', () => {
    const r = cli(['sounds', 'fetch', 'accoustic-grand-piano', '--from', tiny, '--out', join(mkdtempSync(join(tmpdir(), 'sounds-')), 's')]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('did you mean "acoustic-grand-piano"');
    expect(cli(['sounds', 'fetch']).status).toBe(2);
    expect(cli(['sounds', 'play']).status).toBe(2);
  });

  it('fetch: a catalogue whose files point outside gm/ or kits/ is refused, and a name every object has is just unknown', () => {
    const from = mkdtempSync(join(tmpdir(), 'sounds-from-'));
    cpSync(tiny, from, { recursive: true });
    const bad = JSON.parse(readFileSync(join(from, 'catalog.json'), 'utf8'));
    bad.instruments['acoustic-grand-piano'].file = '../../escaped.sf3';
    writeFileSync(join(from, 'catalog.json'), JSON.stringify(bad));
    const out = join(mkdtempSync(join(tmpdir(), 'sounds-')), 's');
    const r = cli(['sounds', 'fetch', 'acoustic-grand-piano', '--from', from, '--out', out]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/is not a pixi-effects-sounds catalogue/);
    expect(existsSync(join(out, '..', '..', 'escaped.sf3'))).toBe(false);
    const proto = cli(['sounds', 'fetch', 'constructor', '--from', tiny, '--out', out]);
    expect(proto.status).toBe(1);
    expect(proto.stderr).toMatch(/no recording "constructor"/);
  });

  it.skipIf(!browser)('fetch <page.html>: a page that never becomes ready fails, even when it asked for some recordings first', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sounds-page-'));
    writeFileSync(join(dir, 'package.json'), '{}');
    writeFileSync(join(dir, 'stuck.html'), '<!DOCTYPE html><script>fetch("https://cdn.jsdelivr.net/npm/pixi-effects-sounds@1.0.0/gm/acoustic-grand-piano.sf3");</script>');
    const r = cli(['sounds', 'fetch', join(dir, 'stuck.html'), '--from', tiny, '--out', join(dir, 'sounds'), '--timeout', '3']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/did not become ready within 3 s/);
    expect(r.stderr).toMatch(/acoustic-grand-piano/);
    expect(existsSync(join(dir, 'sounds'))).toBe(false);
  }, 60_000);

  it.skipIf(!browser)('fetch <page.html>: loads the page, saves what its music uses next to it (whatever its sounds option says)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sounds-'));
    const r = cli(['sounds', 'fetch', 'tests/films/music-recorded.html', '--from', tiny, '--out', join(dir, 'sounds')]);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(existsSync(join(dir, 'sounds/gm/acoustic-grand-piano.sf3'))).toBe(true);
    expect(existsSync(join(dir, 'sounds/kits/standard.sf3'))).toBe(true);
    expect(r.stdout).toMatch(/2 files/);
  }, 180_000);

  it.skipIf(!browser)('check reads the recordings back: which tracks are recorded, and what the page downloads', () => {
    const out = mkdtempSync(join(tmpdir(), 'check-'));
    const r = spawnSync(process.execPath, [join(root, 'ai/tools/pixi-effects.mjs'), 'check', 'tests/films/music-recorded.html', '--no-export', '--out', out], { encoding: 'utf8', cwd: root, timeout: 240_000 });
    expect(r.stdout).toContain('recorded acoustic-grand-piano (piano)');
    expect(r.stdout).toContain('drums  recorded kit standard');
    expect(r.stdout).toMatch(/downloads 2 recordings, 0\.44 MB from http:\/\/127\.0\.0\.1:\d+\/tests\/audio\/assets\/tiny-bank\/sounds\//);
  }, 240_000);
});

// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const root = resolve(__dirname, '../..');
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const build = (out: string, only: string[] = ['--only', 'acoustic-grand-piano,standard']): void => {
  execFileSync(join(root, 'node_modules/.bin/vite-node'), ['scripts/build-sounds.ts', ...only, '--out', out], {
    cwd: root, env: { ...process.env, PE_SOUNDS_SOURCE: join(root, 'tests/audio/assets/tiny-bank/source.sf3') }, stdio: 'pipe',
  });
};

describe.skipIf(!hasFfmpeg)('the sounds package build', () => {
  it('writes one SF3 per instrument and kit, and a catalogue with sizes, ranges and gains; twice the same bytes', () => {
    const a = mkdtempSync(join(tmpdir(), 'sounds-a-')), b = mkdtempSync(join(tmpdir(), 'sounds-b-'));
    build(a); build(b);
    const cat = JSON.parse(readFileSync(join(a, 'catalog.json'), 'utf8'));
    expect(cat.source).toMatchObject({ name: 'GeneralUser GS', version: '2.0.3' });
    const piano = cat.instruments['acoustic-grand-piano'];
    expect(piano).toMatchObject({ file: 'gm/acoustic-grand-piano.sf3', program: 0, family: 'keyboard' });
    expect(piano.low).toBeLessThanOrEqual(36);
    expect(piano.high).toBeGreaterThanOrEqual(84);
    expect(Number.isFinite(piano.gain) && piano.gain > 0.05 && piano.gain < 20).toBe(true);
    expect(cat.kits.standard).toMatchObject({ file: 'kits/standard.sf3', program: 0 });
    expect(Number.isFinite(cat.kits.standard.gain) && cat.kits.standard.gain > 0.05 && cat.kits.standard.gain < 20).toBe(true);
    const sf3 = readFileSync(join(a, 'gm/acoustic-grand-piano.sf3'));
    expect(sf3.toString('ascii', 0, 4)).toBe('RIFF');
    expect(sf3.toString('ascii', 8, 12)).toBe('sfbk');
    expect(piano.bytes).toBe(sf3.length);
    expect(existsSync(join(a, 'kits/standard.sf3'))).toBe(true);
    for (const f of ['catalog.json', 'gm/acoustic-grand-piano.sf3', 'kits/standard.sf3']) expect(readFileSync(join(b, f)).equals(readFileSync(join(a, f))), f).toBe(true);
  }, 120_000);

  it('a whole build leaves no file of an earlier build behind (a renamed recording would ship twice)', () => {
    const a = mkdtempSync(join(tmpdir(), 'sounds-stale-'));
    for (const f of ['gm/renamed-long-ago.sf3', 'kits/old-kit.sf3']) { mkdirSync(join(a, f, '..'), { recursive: true }); writeFileSync(join(a, f), 'old'); }
    build(a, []);
    expect(existsSync(join(a, 'gm/renamed-long-ago.sf3'))).toBe(false);
    expect(existsSync(join(a, 'kits/old-kit.sf3'))).toBe(false);
    expect(existsSync(join(a, 'gm/acoustic-grand-piano.sf3'))).toBe(true);
  }, 180_000);
});

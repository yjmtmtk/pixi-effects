// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// After a release (post-publish:check): a recorded score loaded from jsDelivr as a reader's page loads it — the library, spessasynth_core
// and the recordings of pixi-effects-sounds — plays, exports with sound, and says what it downloaded. Before both are published it is skipped.
const root = resolve(__dirname, '../..');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const sounds = readFileSync(join(root, 'src/audio/music/sounds.ts'), 'utf8').match(/SOUNDS_VERSION = '([^']+)'/)![1];
const head = (url: string) => fetch(url, { method: 'HEAD' }).then((r) => r.ok, () => false);
const onCdn = (await head(`https://cdn.jsdelivr.net/npm/pixi-effects@${version}/dist/index.js`))
  && (await head(`https://cdn.jsdelivr.net/npm/pixi-effects-sounds@${sounds}/catalog.json`));

describe('recorded instruments from the CDN', () => {
  it.skipIf(!onCdn)('the first-recorded page passes the check: sound in the export, the recordings it downloaded named', async () => {
    const out = mkdtempSync(join(tmpdir(), 'check-recorded-'));
    const { stdout } = await promisify(execFile)('node', [
      join(root, 'ai/tools/check.mjs'), join(root, 'tests/films/first-recorded.html'), '--out', out, '--frames', '2', '--timeout', '150',
    ], { timeout: 170_000 });
    expect(stdout).toContain('RESULT: OK');
    expect(stdout).toMatch(new RegExp(`downloads 3 recordings, [\\d.]+ MB from https://cdn\\.jsdelivr\\.net/npm/pixi-effects-sounds@${sounds.replace(/\./g, '\\.')}/`));
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
    expect(report.logs).toEqual([]);
    expect(report.hasAudio).toBe(true);
  }, 190_000);
});

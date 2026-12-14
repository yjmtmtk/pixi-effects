// @vitest-environment node
import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// recorded music is deterministic only with one player: the npm dependency, the templates' import map and the error's hint name one exact version
it('spessasynth_core is pinned exactly, to the version the templates and the error hint load from the CDN', () => {
  const root = resolve(__dirname, '../..');
  const dep = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).dependencies.spessasynth_core;
  expect(dep).toMatch(/^\d+\.\d+\.\d+$/);
  for (const f of ['skills/pixi-effects/template.html', 'ai/chat-template.html', 'src/audio/music/player.ts', 'docs/dsl.md']) {
    const found = [...readFileSync(join(root, f), 'utf8').matchAll(/spessasynth_core@([\d.]+)/g)].map(m => m[1]);
    expect(found.length, f).toBeGreaterThan(0);
    for (const v of found) expect(v, f).toBe(dep);
  }
});

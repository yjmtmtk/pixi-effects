// @vitest-environment node
// Chrome's exports of the native films, written to PE_NATIVE_MAKE_REFERENCES (`node scripts/native-linux.mjs --references`): the Linux run in
// Docker has no Chrome and compares with these (PE_NATIVE_REFERENCE). Made exactly as the native films make theirs (`chromeFile`).
import { describe, it } from 'vitest';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromeFile } from './support/native';
import { filmsEnabled } from './support/withFilm';

const out = process.env.PE_NATIVE_MAKE_REFERENCES;

describe.skipIf(!out || !filmsEnabled || !!process.env.PE_NATIVE_REFERENCE)('native film references', () => {
  for (const name of ['native-layers', 'native-scenes', 'native-sound', 'native-video']) {
    it(name, async () => {
      mkdirSync(out!, { recursive: true });
      copyFileSync(await chromeFile(name), join(out!, `${name}.mp4`));
    }, 120_000);
  }
});

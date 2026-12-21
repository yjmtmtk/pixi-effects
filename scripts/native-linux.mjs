#!/usr/bin/env node
/**
 * The native films on Linux without a GPU: Debian trixie, Dawn on Mesa's lavapipe, ffmpeg, Noto CJK (tests/native-linux/Dockerfile), in
 * Docker on this machine. The container has no Chrome: the films compare with Chrome's exports made here first.
 *
 *   node scripts/native-linux.mjs --references   Chrome's exports of the native films → .superpowers/native-linux/references (needs Chrome, dist/)
 *   node scripts/native-linux.mjs                the native units and films in the container, against those references
 *   node scripts/native-linux.mjs --shell        a shell in the same container (the repository at /work)
 *
 * The repository is mounted at /work; node_modules is a Docker volume of its own (pe-native-linux-modules), filled by `npm ci` when
 * package-lock.json changed, so the Mac's darwin binaries are never used there.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const refs = path.join(root, '.superpowers/native-linux/references');
const FILMS = ['native-layers', 'native-scenes', 'native-sound', 'native-video'];
const IMAGE = 'pe-native-linux';
const args = process.argv.slice(2);
const fail = (msg) => { console.error(msg); process.exit(2); };
const run = (cmd, a, o = {}) => spawnSync(cmd, a, { stdio: 'inherit', cwd: root, ...o }).status ?? 1;

const unknown = args.filter((a) => !['--references', '--shell'].includes(a));
if (unknown.length) fail(`unknown argument ${unknown[0]} (--references, --shell, or nothing)`);
if (!existsSync(path.join(root, 'dist/index.js'))) fail('dist/ is not built: npm run build');

if (args.includes('--references')) {
  const started = Date.now();
  const code = run('npx', ['vitest', 'run', 'tests/films/native-references.test.ts'], { env: { ...process.env, PE_NATIVE_MAKE_REFERENCES: refs } });
  if (code) process.exit(code);
  // a skipped test passes: every reference must be a new file, or an old one would stand in for a drawing that changed
  const notMade = FILMS.filter((f) => { const file = path.join(refs, `${f}.mp4`); return !existsSync(file) || statSync(file).mtimeMs < started - 1000; });
  if (notMade.length) fail(`Chrome's exports were not made for ${notMade.join(', ')} (the test was skipped: it needs Chrome, ffmpeg and dist/)`);
  console.log(`Chrome's exports of ${FILMS.join(', ')} → ${path.relative(root, refs)}`);
  process.exit(0);
}

if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) fail('Docker is not running: start Docker Desktop');
const missing = FILMS.filter((f) => !existsSync(path.join(refs, `${f}.mp4`)));
if (missing.length) fail(`no Chrome references for ${missing.join(', ')}: node scripts/native-linux.mjs --references`);
if (run('docker', ['build', '-q', '-t', IMAGE, 'tests/native-linux']) !== 0) fail('docker build failed');

const install = 'cmp -s package-lock.json node_modules/.pe-lock || { npm ci --no-audit --no-fund && cp package-lock.json node_modules/.pe-lock; }';
const tests = 'npx vitest run tests/tools/native tests/films/native.test.ts';
const shell = args.includes('--shell');
process.exit(run('docker', ['run', '--rm', ...(shell ? ['-it'] : []),
  '-v', `${root}:/work`, '-v', 'pe-native-linux-modules:/work/node_modules',
  '-e', 'PE_NATIVE_REFERENCE=/work/.superpowers/native-linux/references',
  '-e', 'PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1', '-e', 'PUPPETEER_SKIP_DOWNLOAD=1',
  IMAGE, 'sh', '-c', `${install} && ${shell ? 'bash' : tests}`]));

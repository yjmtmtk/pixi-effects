// A small HTTP server over a folder for the URL-page tests (serve-folder.mjs, in a child process): files by path, redirects, paths that
// never answer, a request count per path.
import { spawn } from 'node:child_process';
import { join } from 'node:path';

export interface Served { origin: string; hits(path: string): Promise<number>; close(): Promise<void> }

/** `redirects`: path → location (301); `hang`: paths accepted and never answered; `reset`: paths whose connection is dropped (`resetOnce`: the
 *  first time only); `status`: path → a status to answer; `types`: path → the content-type to answer with; `echo`: paths answered with `{"q": <their query>}`. */
export async function serveFolder(dir: string, o: { redirects?: Record<string, string>; hang?: string[]; reset?: string[]; resetOnce?: string[]; status?: Record<string, number>; types?: Record<string, string>; echo?: string[] } = {}): Promise<Served> {
  const child = spawn(process.execPath, [join(__dirname, 'serve-folder.mjs'), dir, JSON.stringify(o)], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise<number>((done, fail) => {
    let out = '';
    child.stdout.on('data', (d) => { out += d; const m = out.match(/^(\d+)\n/); if (m) done(Number(m[1])); });
    child.on('exit', (code) => fail(new Error(`the test server ended (${code})`)));
  });
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    hits: async (p) => Number(await (await fetch(`${origin}/__hits?p=${encodeURIComponent(p)}`)).text()),
    close: () => new Promise((r) => { child.once('exit', () => r()); child.kill(); }),
  };
}

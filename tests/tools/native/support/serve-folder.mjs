// The server of serveFolder.ts, in a process of its own: a test that downloads synchronously (the module loader's ensureFileSync) blocks its
// own event loop, so a server in the test's process could never answer it. argv: <dir> <options JSON>. Prints its port; GET /__hits?p=<path>
// answers how many times <path> was asked for.
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

const [dir, json] = process.argv.slice(2);
const o = JSON.parse(json || '{}');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.mp4': 'video/mp4' };
const hits = new Map();
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = decodeURIComponent(u.pathname);
  if (p === '/__hits') { res.end(String(hits.get(u.searchParams.get('p')) ?? 0)); return; }
  hits.set(p, (hits.get(p) ?? 0) + 1);
  if (o.redirects?.[p]) { res.writeHead(301, { location: o.redirects[p] }); res.end(); return; }
  if (o.hang?.includes(p)) return;                                     // accepted, never answered
  if (o.reset?.includes(p) || (o.resetOnce?.includes(p) && hits.get(p) === 1)) { req.socket.destroy(); return; }   // a dropped connection
  if (o.echo?.includes(p)) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ q: u.search })); return; }
  if (o.status?.[p]) { res.writeHead(o.status[p], { 'content-type': 'text/plain' }); res.end('status'); return; }
  let file = join(dir, p);
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': o.types?.[p] ?? TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
server.listen(0, '127.0.0.1', () => process.stdout.write(`${server.address().port}\n`));

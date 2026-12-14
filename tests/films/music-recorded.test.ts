// @vitest-environment node
import { it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { runFilms, withFilm, type Film } from './support/withFilm';
import { measureLoudness } from '../../src/audio/loudness';

/** The samples of a wav, one Float32Array per channel, and its rate. */
const decode = (wav: Buffer): { sr: number; ch: Float32Array[] } => {
  let o = 12, fmt = { tag: 1, ch: 2, sr: 48000, bits: 16 }, data = wav.subarray(0, 0);
  while (o + 8 <= wav.length) {
    const id = wav.toString('ascii', o, o + 4), size = wav.readUInt32LE(o + 4);
    if (id === 'fmt ') fmt = { tag: wav.readUInt16LE(o + 8), ch: wav.readUInt16LE(o + 10), sr: wav.readUInt32LE(o + 12), bits: wav.readUInt16LE(o + 22) };
    if (id === 'data') data = wav.subarray(o + 8, o + 8 + size);
    o += 8 + size + (size & 1);
  }
  const bytes = fmt.bits / 8, n = Math.floor(data.length / (bytes * fmt.ch));
  const ch = Array.from({ length: fmt.ch }, () => new Float32Array(n));
  for (let i = 0; i < n; i++) for (let c = 0; c < fmt.ch; c++) {
    const at = (i * fmt.ch + c) * bytes;
    ch[c]![i] = fmt.tag === 3 ? data.readFloatLE(at) : bytes === 2 ? data.readInt16LE(at) / 32768 : data.readInt32LE(at) / 2147483648;
  }
  return { sr: fmt.sr, ch };
};
const peak = (a: { sr: number; ch: Float32Array[] }, from: number, to: number): number => {
  let p = 0;
  for (const c of a.ch) for (let i = Math.floor(from * a.sr); i < Math.min(c.length, Math.floor(to * a.sr)); i++) p = Math.max(p, Math.abs(c[i]!));
  return p;
};
const quiet = async (film: Film): Promise<void> => { expect(await film.eval<string>('JSON.stringify(window.__logs)')).toBe('[]'); };
const sound = (query = ''): Promise<Buffer> => withFilm('music-recorded', async (film) => { await quiet(film); return film.render({ format: 'wav' }); }, { query });

runFilms('Music: recorded instruments in a browser', () => {
  it('becomes ready with no warnings, sounds in every bar, matches the synth score\'s loudness, and is the same on every load', async () => {
    const a = await sound(), b = await sound(), synth = await sound('mode=synth');
    expect(createHash('sha1').update(b).digest('hex')).toBe(createHash('sha1').update(a).digest('hex'));
    expect(createHash('sha1').update(synth).digest('hex')).not.toBe(createHash('sha1').update(a).digest('hex'));
    const rec = decode(a), syn = decode(synth);
    for (let bar = 0; bar < 4; bar++) expect(peak(rec, bar * 2, bar * 2 + 2), `bar ${bar + 1}`).toBeGreaterThan(0.01);
    const lr = measureLoudness(rec.ch, rec.sr).integratedLufs!, ls = measureLoudness(syn.ch, syn.sr).integratedLufs!;
    expect(Math.abs(lr - ls), `recorded ${lr.toFixed(1)} LUFS, synth ${ls.toFixed(1)} LUFS`).toBeLessThan(2);
  }, 240_000);

  it('fetches the recordings only from the sounds folder it was given, never from the CDN', async () => {
    const requests = await withFilm('music-recorded', async (film) => { await quiet(film); return film.eval<string[]>('window.__requests()'); });
    expect(requests.length).toBeGreaterThan(0);
    for (const r of requests) expect(r).toContain('/tests/audio/assets/tiny-bank/sounds/');
  }, 120_000);

  it('stops init with a sentence when the sounds folder is not there, and exports nothing', async () => {
    const [error, exported] = await withFilm('music-recorded', async (film) => [await film.eval<string>('window.__initError'), await film.eval<string>("movie.render({ format: 'wav' }).then(() => 'exported', () => 'refused')")], { query: 'mode=missing' });
    expect(error).toContain('could not load the catalogue of recorded instruments');
    expect(error).toContain('/tests/films/missing/catalog.json');
    expect(error).toContain('sounds fetch');
    expect(exported).toBe('refused');
  }, 120_000);

  it('two movies with the same instruments fetch each file once; destroying one leaves the other its sound', async () => {
    await withFilm('music-recorded', async (film) => {
      await quiet(film);
      const requests = await film.eval<string[]>('window.__requests()');
      const files = requests.filter(r => r.endsWith('.sf3'));
      expect(files.length).toBe(2);                                   // the piano and the kit
      expect(new Set(files).size).toBe(files.length);
      expect(requests.filter(r => r.endsWith('catalog.json')).length).toBe(1);
      await film.eval('movie.destroy()');
      const b64: string = await film.eval(`(async () => { const blob = await movie2.render({ format: 'wav' }); const bytes = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); })()`);
      expect(peak(decode(Buffer.from(b64, 'base64')), 0, 8)).toBeGreaterThan(0.01);
    }, { query: 'mode=two' });
  }, 240_000);
});

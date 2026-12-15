// @vitest-environment node
// A page read for Node: its scripts, its import map pointed at the packages installed beside pixi-effects, its canvases and stylesheets.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(__dirname, '../../..');
const P: any = await import(pathToFileURL(resolve(root, 'ai/tools/native/page.mjs')).href);
const template = readFileSync(resolve(root, 'skills/pixi-effects/template.html'), 'utf8');
const version = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version;

describe('readPage', () => {
  it('the template: its harness script, import map, module script, canvas and stylesheet', () => {
    const p = P.readPage(template);
    expect(p.classicScripts).toHaveLength(1);
    expect(p.classicScripts[0]).toContain('window.__logs = []');
    expect(Object.keys(p.importMap)).toHaveLength(10);
    expect(p.moduleScripts).toHaveLength(1);
    expect(p.moduleScripts[0].code).toContain('new Movie()');
    expect(p.canvases).toEqual([{ id: 'stage', width: 1280, height: 720 }]);
    expect(p.stylesheets).toEqual([`https://cdn.jsdelivr.net/npm/pixi-effects@${version}/dist/loader.css`]);
    expect(p.title).toBe('pixi-effects video');
  });
  it('a module script by src, and scripts in document order', () => {
    const p = P.readPage('<script>a=1</script><script type="module" src="./main.js"></script><script type="module">b()</script><script src="lib.js"></script>');
    expect(p.moduleScripts).toEqual([{ src: './main.js' }, { code: 'b()' }]);
    expect(p.classicScripts).toEqual(['a=1', { src: 'lib.js' }]);
  });
  it('a nomodule script is for browsers without modules: not run', () => {
    const p = P.readPage('<script nomodule>window.old = 1;</script><script>window.now = 1;</script><script type="module" nomodule>x</script>');
    expect(p.classicScripts).toEqual(['window.now = 1;']);
  });
  it('the versions the page pins', () => {
    expect(P.pinnedVersions(P.readPage(template).importMap)).toEqual({ 'pixi-effects': version, 'pixi.js': '8.23.0' });
  });
});

describe('resolveInstalled', () => {
  // in plain Node, as the command runs it (vitest's module transform has no import.meta.resolve)
  const inNode = (spec: string) => spawnSync(process.execPath, ['-e', `import(${JSON.stringify(pathToFileURL(resolve(root, 'ai/tools/native/page.mjs')).href)}).then(P => console.log(JSON.stringify(P.resolveInstalled(${JSON.stringify(spec)}))))`], { encoding: 'utf8' });
  it('a package beside pixi-effects; none; pixi-effects itself', () => {
    expect(JSON.parse(inNode('pixi.js').stdout)).toMatch(new RegExp(`^${pathToFileURL(resolve(root, 'node_modules')).href}/pixi\\.js/`));
    expect(JSON.parse(inNode('no-such-package-xyz').stdout)).toBeNull();
    expect(JSON.parse(inNode('pixi-effects').stdout)).toBe(pathToFileURL(resolve(root, 'dist/index.js')).href);
  });
});

describe('the controller stub', () => {
  it('constructs and answers every method with nothing', async () => {
    const { Controller } = await import(P.CONTROLLER_STUB);
    const c = new Controller({}, { canvas: null });
    expect(c.destroy()).toBeUndefined();
    expect(c.anything(1, 2)).toBeUndefined();
  });
});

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
  it('the versions the page pins', () => {
    expect(P.pinnedVersions(P.readPage(template).importMap)).toEqual({ 'pixi-effects': version, 'pixi.js': '8.23.0' });
  });
});

describe('rewriteSpecifiers', () => {
  const map = { 'pixi-effects': 'x', 'pixi-effects/controller': 'x', 'pixi-filters': 'x', 'lib/': 'x' };
  const to = (s: string) => `file:///x/${s}`;
  it('static, side-effect, re-export and dynamic imports of a mapped name; relative ones stay', () => {
    const code = "import { Movie } from 'pixi-effects';\nimport \"pixi-filters\";\nexport { a } from 'pixi-effects';\nconst m = await import('pixi-filters');\nimport x from './local.js';\nimport y from 'lib/y.js';";
    const r = P.rewriteSpecifiers(code, map, to);
    expect(r.code).toBe("import { Movie } from 'file:///x/pixi-effects';\nimport \"file:///x/pixi-filters\";\nexport { a } from 'file:///x/pixi-effects';\nconst m = await import('file:///x/pixi-filters');\nimport x from './local.js';\nimport y from 'file:///x/lib/y.js';");
    expect(r.missing).toEqual([]);
  });
  it('the controller becomes a stub that does nothing', () => {
    const r = P.rewriteSpecifiers("import { Controller } from 'pixi-effects/controller';", map, to);
    expect(r.code).toBe(`import { Controller } from '${P.CONTROLLER_STUB}';`);
    expect(P.CONTROLLER_STUB).not.toMatch(/['"]/);                     // it goes inside the page's own quotes
  });
  it('a name that is not installed is listed once, by its package', () => {
    const r = P.rewriteSpecifiers("import 'pixi-filters';\nimport('pixi-filters');", map, (s: string) => (s === 'pixi-filters' ? null : to(s)));
    expect(r.missing).toEqual(['pixi-filters']);
  });
  it('a name in a string or a comment is left alone', () => {
    const code = "const s = \"see 'pixi-effects' docs\";\n// import x from 'pixi-effects'\n/* import('pixi-filters') */";
    expect(P.rewriteSpecifiers(code, map, to).code).toBe(code);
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

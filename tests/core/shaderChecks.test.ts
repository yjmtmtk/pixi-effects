import { describe, it, expect } from 'vitest';
import { glslErrors, shaderCode, shaderProblems, uniformDecls, uniformFloats, uniformType, wgslErrors, wrapFragment, wrapWgsl, SHADER_BUILTINS } from '../../src/core/shaderChecks';

const OK = 'void mainImage(out vec4 fragColor, in vec2 fragCoord) { fragColor = vec4(fragCoord / iResolution.xy, 0.0, 1.0); }';
const spec = (o: Record<string, unknown> = {}) => ({ type: 'shader', fragment: OK, ...o }) as never;

describe('uniforms', () => {
  it('a number is a float, 2 to 4 numbers a vector, a hex colour a vec3, anything else nothing', () => {
    expect(uniformType(1.5)).toBe('float');
    expect(uniformType([1, 2])).toBe('vec2');
    expect(uniformType([1, 2, 3])).toBe('vec3');
    expect(uniformType([1, 2, 3, 4])).toBe('vec4');
    expect(uniformType('#ff8040')).toBe('vec3');
    expect(uniformType('#f80')).toBe('vec3');
    for (const bad of [[1], [1, 2, 3, 4, 5], 'red', '#ff80', NaN, Infinity, null, undefined, {}, [1, 'a']]) expect(uniformType(bad), String(bad)).toBeNull();
  });
  it('a colour becomes three channels in 0..1', () => {
    expect(uniformFloats('#ff8000')).toEqual([1, 128 / 255, 0]);
    expect(uniformFloats('#f00')).toEqual([1, 0, 0]);
    expect(uniformFloats([1, 2])).toEqual([1, 2]);
    expect(uniformFloats(3)).toEqual([3]);
  });
  it('declarations: one line each; a name that is not a GLSL identifier is left out', () => {
    expect(uniformDecls({ speed: 1, tint: '#ff0000', pos: [1, 2], 'bad name': 3, '9x': 1 })).toBe('uniform float speed;\nuniform vec3 tint;\nuniform vec2 pos;\n');
  });
});

describe('wrapFragment', () => {
  it('puts #line 1 right before the user\'s first line, so a compiler error says the line the author wrote', () => {
    const { source, userLine } = wrapFragment('// first\nvoid mainImage(out vec4 c, in vec2 f) { c = vec4(1.0); }', { speed: 1 }, false);
    const lines = source.split('\n');
    expect(lines[userLine - 2]).toBe('#line 1');
    expect(lines[userLine - 1]).toBe('// first');
    expect(source.startsWith('#version 300 es')).toBe(true);
    for (const b of SHADER_BUILTINS) expect(source).toContain(b);
    expect(source).toContain('uniform float speed;');
  });
  it('opaque writes alpha 1; transparent premultiplies by the shader\'s alpha', () => {
    expect(wrapFragment(OK, {}, false).source).toContain('vec4(c.rgb, 1.0)');
    expect(wrapFragment(OK, {}, true).source).toContain('vec4(c.rgb * c.a, c.a)');
  });
});

describe('glslErrors', () => {
  it('reads the ANGLE and the Mesa forms and keeps what it cannot read', () => {
    expect(glslErrors("ERROR: 0:2: 'undefinedThing' : undeclared identifier\n")).toEqual(["line 2: 'undefinedThing' : undeclared identifier"]);
    expect(glslErrors('0:5(10): error: syntax error, unexpected $end')).toEqual(['line 5: syntax error, unexpected $end']);
    expect(glslErrors('something odd')).toEqual(['something odd']);
    expect(glslErrors('')).toEqual([]);
  });
});

describe('shaderProblems', () => {
  it('a good shader says nothing', () => { expect(shaderProblems(spec({ uniforms: { speed: 1, tint: '#fff' }, resolution: 0.5, transparent: true }))).toEqual([]); });
  it('no fragment, or no mainImage, shows the shape to write', () => {
    expect(shaderProblems(spec({ fragment: undefined })).join('\n')).toContain('glsl:');
    const p = shaderProblems(spec({ fragment: 'void main() { }' })).join('\n');
    expect(p).toContain('mainImage'); expect(p).toContain('void mainImage(out vec4 fragColor, in vec2 fragCoord)'); expect(p).toContain('main()');
  });
  it('the habits of other GLSL: gl_FragColor, texture2D, varying, #version, declaring a built-in', () => {
    const p = shaderProblems(spec({ fragment: '#version 300 es\nvarying vec2 uv;\nuniform float iTime;\nvoid mainImage(out vec4 c, in vec2 f) { gl_FragColor = texture2D(t, uv); }' })).join('\n');
    expect(p).toContain('gl_FragColor'); expect(p).toContain('fragColor');
    expect(p).toContain('texture2D'); expect(p).toContain('texture(');
    expect(p).toContain('varying');
    expect(p).toContain('#version');
    expect(p).toContain('iTime'); expect(p).toContain('declared for you');
  });
  it('what this version does not provide: iMouse, iChannel0, iDate', () => {
    const p = shaderProblems(spec({ fragment: OK + ' void f() { vec4 m = iMouse; vec4 d = iDate; vec4 t = texture(iChannel0, vec2(0.0)); }' })).join('\n');
    for (const n of ['iMouse', 'iChannel0', 'iDate']) expect(p).toContain(n);
    expect(p).toContain('not provided');
  });
  it('a loop that may not end: while, or a for with a bound that is not a constant', () => {
    expect(shaderProblems(spec({ fragment: OK + ' void f() { while (true) { } }' })).join('\n')).toContain('while');
    expect(shaderProblems(spec({ fragment: OK + ' void g(int n) { for (int i = 0; i < n; i++) { } }' })).join('\n')).toMatch(/for.*constant/);
    expect(shaderProblems(spec({ fragment: OK + ' void h() { for (int i = 0; i < 8; i++) { } }' }))).toEqual([]);
  });
  it('uniforms: a value that is no number, vector or colour, a name that is not an identifier', () => {
    const p = shaderProblems(spec({ uniforms: { a: 'red', 'b c': 1, d: [1] } })).join('\n');
    expect(p).toContain('"a"'); expect(p).toContain('"b c"'); expect(p).toContain('"d"');
  });
  it('resolution and transparent', () => {
    expect(shaderProblems(spec({ resolution: 0 })).join('\n')).toContain('resolution');
    expect(shaderProblems(spec({ resolution: 3 })).join('\n')).toContain('resolution');
    expect(shaderProblems(spec({ transparent: 'yes' })).join('\n')).toContain('transparent');
  });
});

describe('loops that are fine are not warned about (the idioms of Shadertoy)', () => {
  const loop = (code: string) => shaderProblems(spec({ fragment: OK + ' ' + code })).filter(m => m.includes('loop'));
  it('a float loop with a literal like 1. or .5, a bound with && (the raymarch idiom), a #define and an expression of constants', () => {
    expect(loop('void a() { for (float i = 0.; i < 1.; i += .1) { } }')).toEqual([]);
    expect(loop('void b() { for (float i = 0.0; i < .5; i += .1) { } }')).toEqual([]);
    expect(loop('void c(float t) { for (int i = 0; i < 100 && t < 20.0; i++) { } }')).toEqual([]);
    expect(loop('#define STEPS 64\nvoid d() { for (int i = 0; i < STEPS - 1; i++) { } }')).toEqual([]);
    expect(loop('const int N = 4;\nvoid e() { for (int i = 0; i < 2 * N; i++) { } }')).toEqual([]);
    expect(loop('void f() { for (int i = 0; i < 1e2; i++) { } }')).toEqual([]);
  });
  it('a bound that is a variable still warns, alone or joined with other variables', () => {
    expect(loop('void g(int n) { for (int i = 0; i < n; i++) { } }')).toHaveLength(1);
    expect(loop('void h(int n, int m) { for (int i = 0; i < n && i < m; i++) { } }')).toHaveLength(1);
    expect(loop('void k(int n) { for (int i = 0; i < 8 || i < n; i++) { } }')).toHaveLength(1);
  });
});

describe('names, reserved words and the signature', () => {
  it('a uniform named like a GLSL keyword or reserved word is said, and not declared (the compiler would put the error on a header line)', () => {
    const p = shaderProblems(spec({ uniforms: { smooth: 0.5, sample: 1, ok: 2 } })).join('\n');
    expect(p).toContain('"smooth"'); expect(p).toContain('"sample"'); expect(p).toContain('reserved');
    expect(p).not.toContain('"ok"');
    expect(uniformDecls({ smooth: 1, ok: 2 })).toBe('uniform float ok;\n');
  });
  it('compiler errors in the generated parts are not given the author\'s line numbers', () => {
    expect(wrapFragment(OK, { ok: 1 }, false).source).toMatch(/#line 100001/);
    expect(glslErrors("ERROR: 0:100004: 'sample' : syntax error").join('\n')).toMatch(/declarations made from your uniforms/);
    expect(glslErrors("ERROR: 0:200003: 'mainImage' : no matching overloaded function found").join('\n')).toMatch(/mainImage.*void mainImage\(out vec4 fragColor, in vec2 fragCoord\)/);
    expect(glslErrors("ERROR: 0:2: 'x' : undeclared identifier")).toEqual(["line 2: 'x' : undeclared identifier"]);
  });
  it('mainImage without out on the colour, or with other types, warns (it would draw a silent black layer)', () => {
    const w = (sig: string) => shaderProblems(spec({ fragment: `void mainImage(${sig}) { }` })).filter(m => m.includes('signature') || m.includes('out vec4'));
    expect(w('vec4 fragColor, in vec2 fragCoord')).toHaveLength(1);
    expect(w('out vec4 c, in ivec2 f')).toHaveLength(1);
    expect(w('out vec4 fragColor, in vec2 fragCoord')).toEqual([]);
    expect(w('out vec4 O, vec2 U')).toEqual([]);
    expect(w('inout vec4 c, in vec2 f')).toEqual([]);
    expect(w('out highp vec4 c, in vec2 f')).toEqual([]);
  });
});

const WOK = 'fn mainImage(fragCoord: vec2f) -> vec4f { return vec4f(fragCoord / iResolution.xy, 0.0, 1.0); }';
const wspec = (o: Record<string, unknown> = {}) => ({ type: 'shader', wgsl: WOK, ...o }) as never;

describe('the language: glsl, fragment (its old name) or wgsl', () => {
  it('glsl and fragment are the same GLSL; wgsl is WGSL', () => {
    expect(shaderCode({ type: 'shader', glsl: OK } as never)).toEqual({ lang: 'glsl', code: OK });
    expect(shaderCode({ type: 'shader', fragment: OK } as never)).toEqual({ lang: 'glsl', code: OK });
    expect(shaderCode(wspec())).toEqual({ lang: 'wgsl', code: WOK });
  });
  it('two of them, or none, is no code (and shaderProblems says what to write)', () => {
    expect(shaderCode({ type: 'shader', glsl: OK, wgsl: WOK } as never)).toBeNull();
    expect(shaderCode({ type: 'shader', glsl: OK, fragment: OK } as never)).toBeNull();
    expect(shaderCode({ type: 'shader' } as never)).toBeNull();
    const both = shaderProblems({ type: 'shader', glsl: OK, wgsl: WOK } as never).join('\n');
    expect(both).toMatch(/only one of glsl, fragment and wgsl/);
    const none = shaderProblems({ type: 'shader' } as never).join('\n');
    expect(none).toContain("glsl: 'void mainImage(out vec4 fragColor, in vec2 fragCoord)");
    expect(none).toContain("wgsl: 'fn mainImage(fragCoord: vec2f) -> vec4f");
  });
  it('a good GLSL under glsl says nothing, as under fragment', () => {
    expect(shaderProblems({ type: 'shader', glsl: OK, uniforms: { speed: 1 } } as never)).toEqual([]);
  });
  it('code in the other language is named: WGSL under glsl, GLSL under wgsl', () => {
    expect(shaderProblems({ type: 'shader', glsl: WOK } as never).join('\n')).toMatch(/WGSL.*wgsl:/);
    expect(shaderProblems({ type: 'shader', fragment: WOK } as never).join('\n')).toMatch(/WGSL.*wgsl:/);
    expect(shaderProblems(wspec({ wgsl: OK })).join('\n')).toMatch(/GLSL.*glsl:/);
  });
});

describe('wrapWgsl', () => {
  it('declares the built-ins and the uniforms (same names as GLSL), then the author\'s code, then the entry point that calls mainImage', () => {
    const { source, userLine } = wrapWgsl('// first\n' + WOK, { speed: 1, tint: '#ff0000', pos: [1, 2], q: [1, 2, 3, 4] }, false);
    const lines = source.split('\n');
    expect(lines[userLine - 1]).toBe('// first');
    expect(source).toMatch(/struct PeShader \{[^}]*iResolution: vec3<f32>,[^}]*iTime: f32,[^}]*iFrame: i32,[^}]*speed: f32,[^}]*tint: vec3<f32>,[^}]*pos: vec2<f32>,[^}]*q: vec4<f32>/);
    for (const d of ['var<private> iResolution: vec3<f32>;', 'var<private> iTime: f32;', 'var<private> iFrame: i32;', 'var<private> speed: f32;', 'var<private> tint: vec3<f32>;'])
      expect(source).toContain(d);
    expect(source).toContain('@group(0) @binding(0) var<uniform> peShader: PeShader;');
    expect(source).toMatch(/@fragment[\s\S]*mainImage\(vec2<f32>\(pePos\.x, iResolution\.y - pePos\.y\)\)/);
    expect(source.indexOf('@fragment')).toBeGreaterThan(source.indexOf('// first'));
  });
  it('opaque writes alpha 1; transparent premultiplies by the shader\'s alpha', () => {
    expect(wrapWgsl(WOK, {}, false).source).toContain('vec4<f32>(c.rgb, 1.0)');
    expect(wrapWgsl(WOK, {}, true).source).toContain('vec4<f32>(c.rgb * c.a, c.a)');
  });
  it('a uniform whose name WGSL does not allow is left out', () => {
    const s = wrapWgsl(WOK, { loop: 1, ok: 2 }, false).source;
    expect(s).toContain('ok: f32');
    expect(s).not.toMatch(/\bloop: f32/);
  });
});

describe('wrapWgsl with directives (enable, requires, diagnostic must come before every declaration)', () => {
  const user = '// f16 please\nenable f16;\ndiagnostic(off, derivative_uniformity);\n' + WOK;
  const { source, userLine, hoisted } = wrapWgsl(user, { speed: 1 }, false);
  it('moves the leading directives to the top of the module and keeps the author\'s lines where they were', () => {
    const lines = source.split('\n');
    expect(lines[0]).toBe('enable f16;');
    expect(lines[1]).toBe('diagnostic(off, derivative_uniformity);');
    expect(lines[userLine - 1]).toBe('// f16 please');
    expect(lines[userLine + 2]).toBe(WOK);
    expect(lines.filter(l => l === 'enable f16;')).toHaveLength(1);
    expect(hoisted).toEqual([2, 3]);
  });
  it('an error on a moved directive says the author\'s line', () => {
    expect(wgslErrors([{ lineNum: 1, message: "extension 'f16' is not allowed", type: 'error' }], userLine, 4, hoisted)).toEqual(["line 2: extension 'f16' is not allowed"]);
    expect(wgslErrors([{ lineNum: userLine + 3, message: 'x', type: 'error' }], userLine, 4, hoisted)).toEqual(['line 4: x']);
  });
  it('a directive after a declaration is left where it is (the compiler then names its line)', () => {
    const late = wrapWgsl('const K = 1;\nenable f16;\n' + WOK, {}, false);
    expect(late.hoisted).toEqual([]);
    expect(late.source.split('\n')[late.userLine]).toBe('enable f16;');
  });
});

describe('wgslErrors', () => {
  const user = 'fn mainImage(fragCoord: vec2f) -> vec4f {\n  return vec4f(nope, 0.0, 0.0, 1.0);\n}';
  const { userLine } = wrapWgsl(user, {}, false);
  it('an error in the author\'s code says the author\'s line', () => {
    expect(wgslErrors([{ lineNum: userLine + 1, message: "unresolved value 'nope'", type: 'error' }], userLine, 3)).toEqual(["line 2: unresolved value 'nope'"]);
  });
  it('an error before the code is in the declarations; after it, in the entry point made for you; warnings and infos are left out', () => {
    expect(wgslErrors([{ lineNum: 2, message: 'x', type: 'error' }], userLine, 3).join('')).toMatch(/declarations made from your uniforms/);
    expect(wgslErrors([{ lineNum: userLine + 5, message: 'no matching function', type: 'error' }], userLine, 3).join('')).toMatch(/entry point made for you.*fn mainImage\(fragCoord: vec2f\) -> vec4f/);
    expect(wgslErrors([{ lineNum: userLine, message: 'unused', type: 'warning' }, { lineNum: 0, message: 'odd', type: 'error' }], userLine, 3)).toEqual(['odd']);
  });
});

describe('shaderProblems for wgsl', () => {
  it('a good WGSL says nothing', () => {
    expect(shaderProblems(wspec({ uniforms: { speed: 1, tint: '#fff' }, resolution: 0.5, transparent: true }))).toEqual([]);
    expect(shaderProblems(wspec({ wgsl: 'fn mainImage(p: vec2<f32>) -> vec4<f32> { return vec4<f32>(1.0); }' }))).toEqual([]);
  });
  it('no mainImage, or the wrong signature, shows the shape to write', () => {
    expect(shaderProblems(wspec({ wgsl: 'fn main() {}' })).join('\n')).toContain('fn mainImage(fragCoord: vec2f) -> vec4f');
    expect(shaderProblems(wspec({ wgsl: 'fn mainImage(fragCoord: vec2f) { }' })).join('\n')).toMatch(/signature/);
  });
  it('entry points, bindings and the built-ins are written for you', () => {
    const p = shaderProblems(wspec({ wgsl: WOK + '\n@fragment fn f() -> @location(0) vec4f { return vec4f(1.0); }\n@group(0) @binding(3) var<uniform> u: f32;\nvar<private> iTime: f32;' })).join('\n');
    expect(p).toContain('@fragment'); expect(p).toMatch(/@group|@binding|var<uniform>/); expect(p).toMatch(/iTime.*declared for you/);
  });
  it('what this version does not provide, a loop that may not end, a for with no constant bound', () => {
    expect(shaderProblems(wspec({ wgsl: WOK + ' fn f() -> vec4f { return iMouse; }' })).join('\n')).toContain('iMouse');
    expect(shaderProblems(wspec({ wgsl: WOK + ' fn f() { loop { } }' })).join('\n')).toMatch(/loop/);
    expect(shaderProblems(wspec({ wgsl: WOK + ' fn f() { while (true) { } }' })).join('\n')).toMatch(/while/);
    expect(shaderProblems(wspec({ wgsl: WOK + ' fn g(n: i32) { for (var i = 0; i < n; i++) { } }' })).join('\n')).toMatch(/for.*constant/);
    expect(shaderProblems(wspec({ wgsl: WOK + ' const N = 8;\nfn h() { for (var i: i32 = 0; i < N * 2; i++) { } for (var j = 0u; j < 4u; j = j + 1u) { } }' }))).toEqual([]);
  });
  it('a uniform name WGSL does not allow is said (a keyword, a reserved word, a type, a name the layer uses)', () => {
    const p = shaderProblems(wspec({ uniforms: { loop: 1, f32: 2, peShader: 3, ok: 4 } })).join('\n');
    expect(p).toContain('"loop"'); expect(p).toContain('"f32"'); expect(p).toContain('"peShader"'); expect(p).not.toContain('"ok"');
  });
});

describe('shaderProblems for wgsl: loops and overrides, as written in real WGSL', () => {
  const loopWarn = (body: string) => shaderProblems(wspec({ wgsl: `${body}\n${WOK}` })).filter(m => /loop|run for ever|override/.test(m));
  it('a constant bound written as a cast, the other way round, or as an override with a value says nothing', () => {
    expect(loopWarn('const N: u32 = 8u;\nfn f() { for (var i = 0; i < i32(N); i++) { } }')).toEqual([]);
    expect(loopWarn('fn f() { for (var i = 0; 8 > i; i++) { } }')).toEqual([]);
    expect(loopWarn('override STEPS: i32 = 8;\nfn f() { for (var i = 0; i < STEPS; i++) { } }')).toEqual([]);
    expect(loopWarn('fn f() { for (var i = 0u; i < 4u && i != 9u; i++) { } }')).toEqual([]);
  });
  it('a for with no condition, or a bound that is a variable, warns', () => {
    expect(loopWarn('fn f() { for (;;) { break; } }')).toHaveLength(1);
    expect(loopWarn('fn f() { for (var i = 0; ; i++) { break; } }')).toHaveLength(1);
    expect(loopWarn('fn f(n: i32) { for (var i = 0; i < n; i++) { } }')).toHaveLength(1);
    expect(loopWarn('fn f(n: i32) { for (var i = 0; n > i; i++) { } }')).toHaveLength(1);
  });
  it('an override with no value warns (the pipeline could not be made: the layer would stay blank)', () => {
    expect(loopWarn('override STEPS: i32;')).toHaveLength(1);
    expect(loopWarn('override STEPS: i32;')[0]).toMatch(/override STEPS.*value/);
  });
  it('a word inside a nested block comment is not code', () => {
    expect(loopWarn('/* a /* b */ while loop { } */')).toEqual([]);
  });
});

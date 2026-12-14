/**
 * What the shader layer says about what it was given, as sentences (the caller puts `pixi-effects: layer "x": ` in front), and the pieces of
 * GLSL it builds around the author's code. Pure: no Pixi, no DOM. Nothing here throws.
 */
import type { LayerSpec } from '../types';

/** Declared for the author in every shader (Shadertoy names). */
export const SHADER_BUILTINS = ['iResolution', 'iTime', 'iFrame'] as const;
/** Shadertoy names this version does not provide. */
export const SHADER_MISSING = ['iMouse', 'iChannel0', 'iChannel1', 'iChannel2', 'iChannel3', 'iDate', 'iTimeDelta', 'iSampleRate'] as const;

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
/** GLSL ES 3.00 keywords and the words it reserves: a uniform of this name does not compile. */
const RESERVED = new Set(`attribute const uniform varying break continue do for while if else in out inout float int void bool true false discard return
  mat2 mat3 mat4 mat2x2 mat2x3 mat2x4 mat3x2 mat3x3 mat3x4 mat4x2 mat4x3 mat4x4 vec2 vec3 vec4 ivec2 ivec3 ivec4 bvec2 bvec3 bvec4 uvec2 uvec3 uvec4 uint
  sampler2D sampler3D samplerCube sampler2DShadow samplerCubeShadow sampler2DArray sampler2DArrayShadow isampler2D isampler3D isamplerCube isampler2DArray
  usampler2D usampler3D usamplerCube usampler2DArray struct layout centroid flat smooth precision invariant highp mediump lowp
  sample patch subroutine common partition active asm class union enum typedef template this resource goto inline noinline public static extern external
  interface long short double half fixed unsigned superp input output hvec2 hvec3 hvec4 fvec2 fvec3 fvec4 dvec2 dvec3 dvec4 filter sizeof cast namespace using`.split(/\s+/));
const isIdent = (name: string): boolean =>
  IDENT.test(name) && !name.startsWith('gl_') && !name.includes('__') && !RESERVED.has(name) && !(SHADER_BUILTINS as readonly string[]).includes(name);

export type UniformKind = 'float' | 'vec2' | 'vec3' | 'vec4';

/** The GLSL type of a `uniforms` value, or null when it is not one the layer takes (a number, 2–4 numbers, a hex colour). */
export function uniformType(v: unknown): UniformKind | null {
  if (typeof v === 'number') return Number.isFinite(v) ? 'float' : null;
  if (typeof v === 'string') return HEX.test(v) ? 'vec3' : null;
  if (Array.isArray(v) && v.length >= 2 && v.length <= 4 && v.every(n => typeof n === 'number' && Number.isFinite(n))) return `vec${v.length}` as UniformKind;
  return null;
}

/** The numbers a uniform value stands for (a colour is three channels in 0..1). */
export function uniformFloats(v: number | number[] | string): number[] {
  if (typeof v === 'number') return [v];
  if (typeof v === 'string') {
    const h = v.length === 4 ? v.slice(1).replace(/./g, c => c + c) : v.slice(1);
    return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
  }
  return v.slice();
}

/** One `uniform <type> <name>;` line for every uniform that has a usable name and value. */
export function uniformDecls(uniforms: Record<string, unknown>): string {
  let out = '';
  for (const [name, v] of Object.entries(uniforms ?? {})) {
    const type = uniformType(v);
    if (type && isIdent(name)) out += `uniform ${type} ${name};\n`;
  }
  return out;
}

// the generated parts have line numbers of their own (100001 for the declarations, 200001 for main()), so an error in them is not mistaken for a line of the author's
const HEAD = `#version 300 es
#line 100001
precision highp float;
precision highp int;
uniform vec3 iResolution;
uniform float iTime;
uniform int iFrame;
out vec4 pe_out;
`;
const FOOT = (transparent: boolean): string => `
#line 200001
void main() { vec4 c = vec4(0.0, 0.0, 0.0, 1.0); mainImage(c, gl_FragCoord.xy); ${transparent ? 'pe_out = vec4(c.rgb * c.a, c.a);' : 'pe_out = vec4(c.rgb, 1.0);'} }
`;

/**
 * The whole fragment shader: our header, the declared uniforms, then the author's code starting at `#line 1`, so a compiler error names the
 * line the author wrote. `userLine` is the line (1-based) of the whole source where the author's first line sits.
 */
export function wrapFragment(user: string, uniforms: Record<string, unknown>, transparent: boolean): { source: string; userLine: number } {
  const prefix = HEAD + uniformDecls(uniforms) + '#line 1\n';
  return { source: prefix + user + FOOT(transparent), userLine: prefix.split('\n').length };
}

/** A compiler log as short sentences with the author's line numbers (ANGLE `ERROR: 0:2: …` and Mesa `0:2(10): error: …`); what it cannot read stays. */
export function glslErrors(log: string): string[] {
  const out: string[] = [];
  for (const raw of (log ?? '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const angle = /^ERROR:\s*\d+:(\d+):\s*(.*)$/.exec(line);
    const mesa = /^\d+:(\d+)\(\d+\):\s*(?:error|warning):\s*(.*)$/.exec(line);
    const hit = angle ?? mesa;
    if (!hit) { out.push(line); continue; }
    const n = Number(hit[1]);
    if (n >= 200001) out.push(`in the main() made for you, which calls mainImage: ${hit[2]} (write void mainImage(out vec4 fragColor, in vec2 fragCoord))`);
    else if (n >= 100001) out.push(`in the declarations made from your uniforms: ${hit[2]} (a uniform name GLSL does not allow, such as a reserved word?)`);
    else out.push(`line ${n}: ${hit[2]}`);
  }
  return out;
}

// the code without comments; block comments nest (as in WGSL): the depth is counted, so a comment inside a comment is all comment
const stripComments = (code: string): string => {
  let out = '', depth = 0;
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '/' && code[i + 1] === '*') { depth++; i++; out += ' '; continue; }
    if (depth && code[i] === '*' && code[i + 1] === '/') { depth--; i++; out += ' '; continue; }
    if (depth) { out += code[i] === '\n' ? '\n' : ' '; continue; }
    if (code[i] === '/' && code[i + 1] === '/') { while (i < code.length && code[i] !== '\n') i++; out += ' \n'; continue; }
    out += code[i];
  }
  return out;
};

/** What is wrong with a shader layer as written (static: nothing is compiled here). */
export function shaderProblems(spec: LayerSpec): string[] {
  const out: string[] = [];
  const raw = spec as unknown as { glsl?: unknown; fragment?: unknown; wgsl?: unknown; uniforms?: unknown; resolution?: unknown; transparent?: unknown };
  const given = CODE_KEYS.filter(k => raw[k] !== undefined);
  const picked = shaderCode(spec);
  if (given.length > 1) {
    out.push(`write only one of glsl, fragment and wgsl (this layer has ${given.join(' and ')}): glsl for GLSL (fragment is its old name), wgsl for WGSL; the layer is drawn as a checkerboard`);
  } else if (!picked) {
    out.push('the shader\'s code is missing: write { type: \'shader\', glsl: \'void mainImage(out vec4 fragColor, in vec2 fragCoord) { fragColor = vec4(fragCoord / iResolution.xy, 0.0, 1.0); }\' } ' +
      'or, for WebGPU, { type: \'shader\', wgsl: \'fn mainImage(fragCoord: vec2f) -> vec4f { return vec4f(fragCoord / iResolution.xy, 0.0, 1.0); }\' }');
  } else if (picked.lang === 'wgsl') {
    out.push(...wgslProblems(picked.code));
  } else if (/\bfn\s+mainImage\s*\(/.test(stripComments(picked.code))) {
    out.push(`this is WGSL (fn mainImage): write it as wgsl: '…' instead of ${given[0]}: '…'`);
  } else {
    const code = stripComments(picked.code);
    if (!/\bvoid\s+mainImage\s*\(/.test(code)) {
      out.push('there is no mainImage: write void mainImage(out vec4 fragColor, in vec2 fragCoord) { … } (Shadertoy style; the layer calls it for every pixel)' +
        (/\bvoid\s+main\s*\(/.test(code) ? ' and not main()' : ''));
    } else {
      if (/\bvoid\s+main\s*\(/.test(code)) out.push('main() is written for you (it calls your mainImage): remove your main()');
      if (!/\bvoid\s+mainImage\s*\(\s*(?:out|inout)\s+(?:(?:highp|mediump|lowp)\s+)?vec4\s+\w+\s*,\s*(?:in\s+)?(?:(?:highp|mediump|lowp)\s+)?vec2\s+\w+\s*\)/.test(code)) {
        out.push('the signature of mainImage must be void mainImage(out vec4 fragColor, in vec2 fragCoord): the colour parameter is out (without out the layer draws black and nothing says why) and the position is a vec2');
      }
    }
    if (/^\s*#version\b/m.test(code)) out.push('#version is added for you (GLSL ES 3.00): remove it');
    if (/\bgl_FragColor\b/.test(code)) out.push('gl_FragColor does not exist here: write the colour into the fragColor parameter of mainImage');
    if (/\btexture2D\s*\(|\btextureCube\s*\(/.test(code)) out.push('texture2D is GLSL ES 1.00: this is GLSL ES 3.00, write texture(…) (and note that this version has no textures to read)');
    if (/\b(?:varying|attribute)\b/.test(code)) out.push('varying and attribute are not used in a fragment-only shader: remove them');
    for (const b of SHADER_BUILTINS) {
      if (new RegExp(`\\buniform\\s+\\w+\\s+${b}\\b`).test(code)) out.push(`${b} is declared for you: remove your uniform ${b}`);
    }
    const missing = SHADER_MISSING.filter(n => new RegExp(`\\b${n}\\b`).test(code));
    if (missing.length) out.push(`${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} not provided in this version (the shader has iResolution, iTime, iFrame and your uniforms); the shader will not compile`);
    if (/\bwhile\s*\(/.test(code)) out.push('a while loop may never end and a GPU cannot be stopped: use a for loop with a constant bound');
    const consts = new Set([...code.matchAll(/\bconst\s+(?:int|float|uint)\s+(\w+)/g)].map(m => m[1]!).concat([...code.matchAll(/#define\s+(\w+)/g)].map(m => m[1]!)));
    // a bound is constant when it is made of GLSL number literals (1, 1., .5, 1e2, 10u), consts, #defines and + - * / % ( )
    const constant = (expr: string): boolean => {
      const rest = expr.replace(/\d+\.?\d*(?:[eE][-+]?\d+)?[uUfF]?|\.\d+(?:[eE][-+]?\d+)?[fF]?|[A-Za-z_]\w*/g, t => (/^[A-Za-z_]/.test(t) && !consts.has(t) ? '?' : ''));
      return /^[\s+\-*/%()]*$/.test(rest);
    };
    for (const m of code.matchAll(/\bfor\s*\(\s*(?:int|float|uint)\s+\w+\s*=\s*[^;]+;\s*\w+\s*(?:<=|>=|<|>|!=)\s*([^;]+?)\s*;/g)) {
      const bound = m[1]!;
      const ands = bound.split('&&'), ors = bound.split('||');
      const ok = ors.length > 1 ? ors.every(part => constant(part.split('&&')[0]!.replace(/<.*$/, ''))) : ands.length > 1 ? ands.some(constant) || constant(ands[0]!) : constant(bound);
      if (!ok) {
        out.push(`a for loop with the bound "${bound}" may run for ever: use a constant bound (a number or a const) and break out early`);
        break;
      }
    }
  }
  const ident = picked?.lang === 'wgsl' ? isWgslIdent : isIdent;
  const lang = picked?.lang === 'wgsl' ? 'WGSL' : 'GLSL';
  if (raw.uniforms !== undefined) {
    if (raw.uniforms === null || typeof raw.uniforms !== 'object' || Array.isArray(raw.uniforms)) {
      out.push('uniforms is an object of names to values: { speed: 1, tint: \'#ff8040\', pos: [0.5, 0.5] }');
    } else {
      for (const [name, v] of Object.entries(raw.uniforms as Record<string, unknown>)) {
        if (!ident(name)) out.push(lang === 'GLSL'
          ? `uniform "${name}" is not a name GLSL can use (letters, digits and _, not starting with a digit; not a GLSL keyword or reserved word such as sample, smooth, filter, input; not iResolution / iTime / iFrame)`
          : `uniform "${name}" is not a name WGSL can use here (letters, digits and _, not starting with a digit or __; not a WGSL keyword, reserved word or type such as loop, var, filter, f32, vec3f; not iResolution / iTime / iFrame or a name the layer uses: ${WGSL_INTERNAL.join(', ')})`);
        else if (uniformType(v) === null) out.push(`uniform "${name}": ${JSON.stringify(v)} is not a number, 2 to 4 numbers or a '#rrggbb' colour`);
      }
    }
  }
  if (raw.resolution !== undefined && !(typeof raw.resolution === 'number' && raw.resolution > 0 && raw.resolution <= 2)) {
    out.push(`resolution ${JSON.stringify(raw.resolution)} is not a number above 0 and at most 2 (0.5 draws a quarter of the pixels and scales up); 1 is used`);
  }
  if (raw.transparent !== undefined && typeof raw.transparent !== 'boolean') out.push('transparent is true or false (true uses the shader\'s alpha; the default draws opaque)');
  return out;
}

// ---------------------------------------------------------------- the language, and WGSL

const CODE_KEYS = ['glsl', 'fragment', 'wgsl'] as const;

/** The code of a shader layer and its language: `glsl` (or its old name `fragment`) is GLSL, `wgsl` is WGSL. Null when none or more than one is given. */
export function shaderCode(spec: LayerSpec): { lang: 'glsl' | 'wgsl'; code: string } | null {
  const raw = spec as unknown as Record<string, unknown>;
  const given = CODE_KEYS.filter(k => raw[k] !== undefined);
  if (given.length !== 1) return null;
  const code = raw[given[0]!];
  if (typeof code !== 'string' || code.trim() === '') return null;
  return { lang: given[0] === 'wgsl' ? 'wgsl' : 'glsl', code };
}

/** Names the generated WGSL uses: a uniform of one of these names would clash. */
export const WGSL_INTERNAL = ['peShader', 'PeShader', 'pePos', 'pe_main', 'pe_vertex', 'mainImage'] as const;
const WGSL_RESERVED = new Set(`alias break case const const_assert continue continuing default diagnostic discard else enable false fn for if let loop override requires return struct switch true var while
  NULL Self abstract active alignas alignof as asm asm_fragment async attribute auto await become binding_array cast catch class co_await co_return co_yield coherent column_major common compile
  compile_fragment concept const_cast consteval constexpr constinit crate debugger decltype delete demote demote_to_helper do dynamic_cast enum explicit export extends extern external fallthrough
  filter final finally friend from fxgroup get goto groupshared highp impl implements import inline instanceof interface layout lowp macro macro_rules match mediump meta mod module move mut mutable
  namespace new nil noexcept noinline nointerpolation noperspective null nullptr of operator package packoffset partition pass patch pixelfragment precise precision premerge priv protected pub public
  readonly ref regardless register reinterpret_cast require resource restrict self set shared sizeof smooth snorm static static_assert static_cast std subroutine super target template this thread_local
  throw trait try type typedef typeid typename typeof union unless unorm unsafe unsized use using varying virtual volatile wgsl where with writeonly yield
  bool f16 f32 i32 u32 vec2 vec3 vec4 mat2x2 mat2x3 mat2x4 mat3x2 mat3x3 mat3x4 mat4x2 mat4x3 mat4x4 vec2f vec3f vec4f vec2i vec3i vec4i vec2u vec3u vec4u vec2h vec3h vec4h
  mat2x2f mat2x3f mat2x4f mat3x2f mat3x3f mat3x4f mat4x2f mat4x3f mat4x4f array atomic ptr sampler sampler_comparison texture_2d texture_3d texture_cube`.split(/\s+/));
const isWgslIdent = (name: string): boolean =>
  IDENT.test(name) && name !== '_' && !name.startsWith('__') && !WGSL_RESERVED.has(name) && !(SHADER_BUILTINS as readonly string[]).includes(name) && !(WGSL_INTERNAL as readonly string[]).includes(name);

const WGSL_TYPE: Record<UniformKind, string> = { float: 'f32', vec2: 'vec2<f32>', vec3: 'vec3<f32>', vec4: 'vec4<f32>' };

/** The uniforms the WGSL layer declares, in order (a name WGSL does not allow, or a value that is not a uniform, is left out). */
export function wgslUniforms(uniforms: Record<string, unknown>): Array<{ name: string; kind: UniformKind; type: string }> {
  const out: Array<{ name: string; kind: UniformKind; type: string }> = [];
  for (const [name, v] of Object.entries(uniforms ?? {})) {
    const kind = uniformType(v);
    if (kind && isWgslIdent(name)) out.push({ name, kind, type: WGSL_TYPE[kind] });
  }
  return out;
}

// the vertex stage: a quad already in clip space (the layer draws it straight into its own texture, with no transform)
const WGSL_VERTEX = `@vertex
fn pe_vertex(@location(0) aPosition: vec2<f32>) -> @builtin(position) vec4<f32> { return vec4<f32>(aPosition, 0.0, 1.0); }
`;

/** Directives (enable, requires, diagnostic) at the start of the author's code: WGSL wants them before every declaration. */
const DIRECTIVE = /^\s*(?:enable|requires|diagnostic)\b[^;]*;\s*$/;

/**
 * The whole WGSL module: the filter's header, the built-ins and the uniforms (a struct PixiJS fills, copied into private variables of the
 * same names, so the author writes iTime and speed as in GLSL), the author's code, then the entry point that calls mainImage with fragCoord
 * in the layer's pixels from the bottom left. `userLine` is the line (1-based) where the author's first line sits.
 */
export function wrapWgsl(user: string, uniforms: Record<string, unknown>, transparent: boolean): { source: string; userLine: number; hoisted: number[] } {
  const us = wgslUniforms(uniforms);
  // the leading directives go to the very top; their lines stay as blank lines, so the author's line numbers hold
  const lines = user.split('\n'), plain = stripComments(user).split('\n'), hoisted: number[] = [], top: string[] = [];
  for (let k = 0; k < lines.length; k++) {
    if (!plain[k]!.trim()) continue;
    if (!DIRECTIVE.test(plain[k]!)) break;
    top.push(lines[k]!.trim()); hoisted.push(k + 1); lines[k] = '';
  }
  const fields = [['iResolution', 'vec3<f32>'], ['iTime', 'f32'], ['iFrame', 'i32'], ...us.map(u => [u.name, u.type])];
  const head = (top.length ? top.join('\n') + '\n' : '') + WGSL_VERTEX +
    `struct PeShader { ${fields.map(([n, t]) => `${n}: ${t},`).join(' ')} };\n` +
    '@group(0) @binding(0) var<uniform> peShader: PeShader;\n' +
    fields.map(([n, t]) => `var<private> ${n}: ${t};`).join('\n') + '\n';
  const foot = `
@fragment
fn pe_main(@builtin(position) pePos: vec4<f32>) -> @location(0) vec4<f32> {
  ${fields.map(([n]) => `${n} = peShader.${n};`).join(' ')}
  let c = mainImage(vec2<f32>(pePos.x, iResolution.y - pePos.y));
  return ${transparent ? 'vec4<f32>(c.rgb * c.a, c.a)' : 'vec4<f32>(c.rgb, 1.0)'};
}
`;
  return { source: head + lines.join('\n') + '\n' + foot, userLine: head.split('\n').length, hoisted };
}

/** WebGPU compilation messages as short sentences with the author's line numbers (errors only). */
export function wgslErrors(messages: ReadonlyArray<{ lineNum: number; message: string; type: string }>, userLine: number, userLines: number, hoisted: number[] = []): string[] {
  const out: string[] = [];
  for (const m of messages) {
    if (m.type !== 'error') continue;
    if (!m.lineNum) { out.push(m.message); continue; }
    if (m.lineNum <= hoisted.length) { out.push(`line ${hoisted[m.lineNum - 1]}: ${m.message}`); continue; }
    const n = m.lineNum - userLine + 1;
    if (n < 1) out.push(`in the declarations made from your uniforms: ${m.message} (a uniform name WGSL does not allow?)`);
    else if (n > userLines) out.push(`in the entry point made for you, which calls mainImage: ${m.message} (write fn mainImage(fragCoord: vec2f) -> vec4f)`);
    else out.push(`line ${n}: ${m.message}`);
  }
  return out;
}

function wgslProblems(raw: string): string[] {
  const out: string[] = [];
  const code = stripComments(raw);
  if (/\bvoid\s+mainImage\s*\(/.test(code)) return [`this is GLSL (void mainImage): write it as glsl: '…' instead of wgsl: '…'`];
  if (!/\bfn\s+mainImage\s*\(/.test(code)) {
    out.push('there is no mainImage: write fn mainImage(fragCoord: vec2f) -> vec4f { … } (the layer calls it for every pixel and draws the colour it returns)');
  } else if (!/\bfn\s+mainImage\s*\(\s*\w+\s*:\s*vec2(?:f|<\s*f32\s*>)\s*,?\s*\)\s*->\s*vec4(?:f|<\s*f32\s*>)/.test(code)) {
    out.push('the signature of mainImage must be fn mainImage(fragCoord: vec2f) -> vec4f: one vec2f, the position in the layer\'s pixels from the bottom left, and the colour returned');
  }
  if (/@(?:fragment|vertex|compute)\b/.test(code)) out.push('the @fragment entry point is written for you (it calls your mainImage): remove your @fragment / @vertex functions');
  if (/@group\s*\(|@binding\s*\(|var\s*<\s*uniform\b/.test(code)) out.push('bindings are made for you: declare values in uniforms (they are named the same in the code) and remove @group / @binding / var<uniform>');
  for (const b of SHADER_BUILTINS) {
    if (new RegExp(`\\b(?:var|let|const|override)(?:\\s*<[^>]*>)?\\s+${b}\\b`).test(code)) out.push(`${b} is declared for you: remove your declaration of ${b}`);
  }
  const missing = SHADER_MISSING.filter(n => new RegExp(`\\b${n}\\b`).test(code));
  if (missing.length) out.push(`${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} not provided in this version (the shader has iResolution, iTime, iFrame and your uniforms); the shader will not compile`);
  if (/\bloop\s*\{/.test(code)) out.push('a loop { } may never end and a GPU cannot be stopped: use a for loop with a constant bound');
  if (/\bwhile\b/.test(code)) out.push('a while loop may never end and a GPU cannot be stopped: use a for loop with a constant bound');
  for (const m of code.matchAll(/\boverride\s+(\w+)\s*(?::\s*\w+)?\s*;/g)) out.push(`override ${m[1]} has no value: give it one (override ${m[1]}: i32 = 8;), or the shader cannot be drawn`);
  const consts = new Set([...code.matchAll(/\b(?:const|override)\s+(\w+)/g)].map(m => m[1]!));
  const CASTS = new Set(['i32', 'u32', 'f32', 'f16']);
  const constant = (expr: string): boolean => {
    const rest = expr.replace(/0[xX][0-9a-fA-F]+[iu]?|\d+\.?\d*(?:[eE][-+]?\d+)?[iufh]?|\.\d+(?:[eE][-+]?\d+)?[fh]?|[A-Za-z_]\w*/g, t => (/^[A-Za-z_]/.test(t) && !consts.has(t) && !CASTS.has(t) ? '?' : ''));
    return /^[\s+\-*/%()]*$/.test(rest);
  };
  for (const m of code.matchAll(/\bfor\s*\(([^;]*);([^;]*);/g)) {
    const v = /\b(?:var|let)\s+(\w+)/.exec(m[1]!)?.[1];
    const cond = m[2]!.trim();
    // a comparison bounds the loop when the side that is not the loop's variable is a constant
    const bounded = (part: string): boolean => {
      const c = /^\s*\(?\s*(.+?)\s*(<=|>=|<|>|!=)\s*(.+?)\s*\)?\s*$/.exec(part);
      if (!c) return false;
      const [l, r] = [c[1]!.trim(), c[3]!.trim()];
      if (v && l === v) return constant(r);
      if (v && r === v) return constant(l);
      return constant(l) || constant(r);
    };
    const ok = cond !== '' && cond.split('||').every(o => o.split('&&').some(bounded));
    if (!ok) { out.push(cond ? `a for loop with the condition "${cond}" may run for ever: use a constant bound (a number or a const) and break out early` : 'a for loop with no condition may run for ever and a GPU cannot be stopped: give it a constant bound'); break; }
  }
  return out;
}

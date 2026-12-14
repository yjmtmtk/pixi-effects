# WGSL shader layer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `{ type: 'shader', wgsl }` drawn by PixiJS's WebGPU renderer, and `glsl` as the name of the GLSL layer (`fragment` an alias).

**Architecture:** static checks and code wrapping in `src/core/shaderChecks.ts` (pure); `src/sequences/Shader.ts` picks the language, keeps the
WebGL2 path for GLSL and adds a Filter → RenderTexture path for WGSL on the WebGPU renderer.

**Tech Stack:** PixiJS 8.23 (Filter, GpuProgram, UniformGroup, RenderTexture), WebGPU `getCompilationInfo`, vitest, real Chrome via tests/films/shader.html.

**Spec:** docs/superpowers/specs/2026-12-15-wgsl-shader-design.md

## Global Constraints

- 1.0 API frozen: additive only; `fragment` keeps working with no new warning.
- Warnings start `pixi-effects: <layer>: ` and say what to write.
- Every doc example writes `glsl`, never `fragment`.

## Review Focus

1. A `wgsl` layer under a scaled / rotated / threeD parent: fragCoord stays in the layer's own pixels (render target, not screen).
2. `resolution: 0.5` with `wgsl`: iResolution and fragCoord in the buffer's pixels.
3. Rebuild / destroy: the RenderTexture and filter are destroyed, no leak across `movie.rebuild()`.
4. Export and seeking in any order give the same pictures (pure function of time).
5. WebGL backend: a warning and the checkerboard, never a blank or a throw.

---

### Task 1: checks and wrapping (pure)

**Files:** Modify `src/core/shaderChecks.ts`; Test `tests/core/shaderChecks.test.ts`.

**Produces:** `shaderCode(spec): { lang: 'glsl' | 'wgsl'; code: string } | null`; `wrapWgsl(user, uniforms, transparent): { source; userLine }`;
`wgslErrors(messages: { lineNum: number; message: string; type: string }[], userLine, userLines): string[]`; `shaderProblems(spec)` covers `glsl` /
`wgsl` / both / neither; `wgslUniformStruct(uniforms)` field list in order.

- [ ] Tests first: `glsl` and `fragment` read the same; two keys warn; neither names all three; WGSL wrap declares builtins and uniforms
  as private vars and calls `mainImage`; error lines map to the author's; WGSL static problems; GLSL-in-wgsl and WGSL-in-glsl hints.
- [ ] Implement, run `npx vitest run tests/core/shaderChecks.test.ts`, commit.

### Task 2: the layer

**Files:** Modify `src/sequences/Shader.ts`, `src/types.ts`, `src/core/layerKeys.ts`, `src/core/typeGuess.ts`; Test `tests/sequences/Shader.test.ts`, `tests/tools/shader.test.ts` (+ `tests/films/shader.html` if needed).

- [ ] Unit (mocked pixi): `glsl` key compiles like `fragment`; `wgsl` on a non-WebGPU renderer warns once and draws the checkerboard.
- [ ] Browser (both backends): WGSL gradient pixels at three moments equal the GLSL formula's, seek orders agree; compile error line; transparent
  blend; resolution 0.5; uniforms keyframes; under a scaled parent fragCoord is unchanged; rebuild does not leak; WebGL backend warns + checkerboard.
- [ ] Implement, run the shader tests, commit.

### Task 3: docs

**Files:** `docs/dsl.md`, `skills/pixi-effects/reference/{pitfalls,cheatsheet,recipes}.md`, `skills/pixi-effects/SKILL.md`, `docs/roadmap.md` (2.0: remove `fragment`), `CHANGELOG.md`, regenerate (`npm run build:ai`).

- [ ] `glsl` everywhere, a WGSL example and its rules, `fragment` deprecated (works in 1.x, removed in 2.0); a `shader-wgsl` recipe tested by the recipe tests.
- [ ] `npm run test:changed`, commit.

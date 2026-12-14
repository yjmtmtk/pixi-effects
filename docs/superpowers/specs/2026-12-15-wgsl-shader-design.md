# WGSL shader layer (and `glsl` as the name of the GLSL one) — design

Date: 2026-12-15. Approved by the owner in conversation ("オススメでGO").

## Why

A shader layer today is GLSL only, drawn with a WebGL2 context of its own. A render without a browser (PixiJS on Dawn in Node, the planned
`render --native`) has WebGPU and no WebGL, so a GLSL layer cannot be drawn there. A WGSL shader layer drawn by PixiJS's own WebGPU renderer
works in a WebGPU browser and in Dawn alike. Naming the GLSL key `glsl` makes the two read as a pair.

## Goals

- `{ type: 'shader', wgsl: '…' }`: write `fn mainImage(fragCoord: vec2f) -> vec4f`; `iResolution` (vec3f), `iTime` (f32), `iFrame` (i32) and
  every name in `uniforms` (f32 / vec2f / vec3f / vec4f) are declared for the author, with the same names as in GLSL. Everything else is the
  GLSL layer's: `uniforms` and their keyframe paths, `width` / `height`, `resolution`, `transparent`, masks, mattes, filters, threeD.
- `fragCoord` in the layer's own pixels, origin bottom left, pixel centres at .5 (as GLSL's `gl_FragCoord`).
- `glsl: '…'` is the GLSL layer; `fragment` stays a working alias for all of 1.x.
- A compile error names the author's own line numbers and the layer is the magenta checkerboard (as GLSL).
- Static problems warn before compiling (no `mainImage`, a GLSL signature in `wgsl`, a WGSL one in `glsl`, `@fragment` / `@vertex` written,
  a builtin declared again, `loop` / `while`, a `for` with no constant bound, Shadertoy names not provided, uniform names WGSL does not allow).

## Non-goals

- No GLSL → WGSL translation; no `iChannel` textures; no multi-pass.
- The native render itself (a later design). Its docs will say: `glsl` is not available there, write `wgsl`.

## Decisions

- `fragment` is deprecated **in the docs only**: no runtime warning in 1.x (a warning would make `check` fail on pages that passed: a
  breaking change in practice). Every doc and recipe writes `glsl`. 2.0 removes `fragment` (docs/roadmap 2.0 plan).
- Exactly one of `glsl`, `fragment`, `wgsl`: two of them warn and the layer is the checkerboard.
- On the WebGL renderer (a browser without WebGPU) a `wgsl` layer warns once ("WGSL needs WebGPU … write glsl") and is the checkerboard.
- Drawing: the WGSL is a PixiJS `Filter` (GpuProgram only) on a sprite of the layer's buffer size, rendered by the movie's renderer into a
  RenderTexture of that size for each frame (`awaitFrameAt`, the path playback and export share); the layer's sprite shows the RenderTexture.
  No readback, no second GPU context. `fragCoord = vec2(pos.x, iResolution.y - pos.y)` from `@builtin(position)`.
- Compile errors: the module is compiled once at build with `device.createShaderModule` + `getCompilationInfo()`; line numbers are mapped
  back by the number of generated lines before the author's code; errors in the generated code say so.
- Version 1.9.0 (additive).

## Left to the builder

Exact warning wording (follow the GLSL layer's), the WGSL reserved-word list, test page layout.

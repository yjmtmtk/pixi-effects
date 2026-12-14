import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    controller: 'src/Controller.ts',
    present: 'src/present/index.ts',
    '3d': 'src/3d/index.ts',
    sound: 'src/core/soundEntry.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  sourcemap: true,
  splitting: true,
  treeshake: true,
  target: 'es2022',
  external: ['pixi.js', 'mediabunny', 'spessasynth_core', 'pixi-filters', '@pixi/3d', '@pixi/3d/extras'],
  onSuccess: 'cp src/loader.css dist/loader.css',        // the loader's stylesheet is shipped as it is: `pixi-effects/loader.css`
});

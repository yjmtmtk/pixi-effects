# tiny-bank

A small cut of GeneralUser GS 2.0.3 (see `LICENSE`) for the tests: the grand piano on keys 36–84 and the standard drum kit on the
ten keys pixi-effects' drum names play, every velocity, samples as Ogg Vorbis q4 (`source.sf3`, about 0.44 MB).

`sounds/` is that bank run through the package build, as the library reads it (`catalog.json`, `gm/acoustic-grand-piano.sf3`,
`kits/standard.sf3`):

    PE_SOUNDS_SOURCE=tests/audio/assets/tiny-bank/source.sf3 npx vite-node scripts/build-sounds.ts --only acoustic-grand-piano,standard --out tests/audio/assets/tiny-bank/sounds

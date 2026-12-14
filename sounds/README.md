# pixi-effects-sounds

The recorded instruments that [pixi-effects](https://github.com/yjmtmtk/pixi-effects) `music` plays when a score asks for them
(`sound: 'recorded'`, or an instrument named by its General MIDI name such as `acoustic-grand-piano` or `cello`): the 128 General
MIDI programs and eight drum kits, one small SF3 file each, so a page downloads only what its music uses.

You do not install or import this package yourself. pixi-effects fetches the files it needs from jsDelivr, at the version it pins;
`npx pixi-effects sounds fetch <page.html>` saves them next to a page for offline use (`init({ sounds: './sounds/' })`), and
`npx pixi-effects sounds list` shows what there is, with sizes.

## Contents

- `gm/<name>.sf3`: one General MIDI program (`gm/acoustic-grand-piano.sf3`, `gm/electric-bass-finger.sf3`, …)
- `kits/<name>.sf3`: one drum kit (`standard`, `room`, `power`, `electronic`, `tr-808`, `jazz`, `brush`, `orchestra`)
- `catalog.json`: for every file its size, its key range and the gain that matches its loudness to pixi-effects' synthesiser

## Credit

The sounds are **GeneralUser GS 2.0.3** by S. Christian Collins (https://www.schristiancollins.com), cut into one preset per
file with its samples compressed to Ogg Vorbis. GeneralUser GS may be used for music, private or commercial; see `LICENSE`.
The files are built by `scripts/build-sounds.ts` in the pixi-effects repository.

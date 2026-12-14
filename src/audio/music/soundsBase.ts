// Where the recorded instruments come from (init({ sounds }), musicBuffer / musicEnvelope's `sounds`): kept out of the music chunk so the
// movie can check the option at init.

/** The folder or URL of `sounds`, checked and made absolute against the page (with a closing `/`); undefined: the default CDN. */
export function soundsBase(sounds: unknown, who: string): string | undefined {
  if (sounds === undefined) return undefined;
  if (typeof sounds !== 'string' || sounds.trim() === '') {
    throw new Error(`pixi-effects: ${who}: sounds is the folder or URL that holds the recorded instruments (catalog.json, gm/, kits/), such as sounds: './sounds/' (made by \`npx pixi-effects sounds fetch <page.html>\`); got ${JSON.stringify(sounds)}`);
  }
  let url = sounds.trim();
  if (typeof document !== 'undefined' && document.baseURI) url = new URL(url, document.baseURI).href;
  return url.endsWith('/') ? url : `${url}/`;
}

import geistMonoMedium from '../../assets/fonts/geist-mono/GeistMono-Medium.woff2';
import geistMonoRegular from '../../assets/fonts/geist-mono/GeistMono-Regular.woff2';
import geistMonoSemiBold from '../../assets/fonts/geist-mono/GeistMono-SemiBold.woff2';

/**
 * The extension's panels on Steam's pages live in a shadow root of their own, so that Steam's
 * styles and the extension's do not touch. Their stylesheet's variables are declared on the
 * shadow's host instead of the page's root.
 */

/**
 * Geist Mono, for figures, from the extension itself (SIL Open Font License, its text in
 * `assets/fonts/geist-mono/OFL.txt`). The files are bundled into the script and given to the page
 * as data, so drawing on Steam's pages asks nobody for anything: no stylesheet from another host
 * enters Steam's page, and no font service learns that the seller is on Steam. Clash Display and
 * Satoshi are not bundled (their licence does not let a package hold them): on Steam's pages the panels
 * use the tokens' own fallbacks for them.
 */
/** The family name the bundled faces are given; the tokens' mono stack names it first. */
export const FLOATLINE_MONO = 'Geist Mono';

const GEIST_MONO: readonly (readonly [Uint8Array<ArrayBuffer>, string])[] = [
  [geistMonoRegular, '400'],
  [geistMonoMedium, '500'],
  [geistMonoSemiBold, '600'],
];

/** Font faces must be in the page's own font set to reach a shadow root. */
export function addBundledFonts(document: Document): void {
  if ([...document.fonts].some((face) => face.family === FLOATLINE_MONO)) return;
  for (const [bytes, weight] of GEIST_MONO) {
    const face = new FontFace(FLOATLINE_MONO, bytes, { weight, style: 'normal' });
    document.fonts.add(face);
    void face.load();
  }
}

export function shadowStylesheet(css: string): string {
  return css.replace(/@import\s+url\([^)]*\)\s*;?/g, '').replace(/:root\b/g, ':host');
}

/** A host element holding a shadow root with the stylesheet in it. */
export function createShadowHost(
  document: Document,
  id: string,
  css: string,
): { readonly host: HTMLElement; readonly root: ShadowRoot } {
  const existing = document.getElementById(id);
  existing?.remove();
  const host = document.createElement('div');
  host.id = id;
  const root = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = shadowStylesheet(css);
  root.append(style);
  return { host, root };
}

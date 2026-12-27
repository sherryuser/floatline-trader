/**
 * Where this build of the extension finds Floatline and Steam: the API it talks to, the site's
 * origins (which alone may hand it a pairing code or ask it to send an offer; the first is the one
 * its links open), and Steam's two hosts. Fixed when the extension is built (`scripts/build.ts`),
 * and the same addresses its manifest names. Steam's hosts are the real ones in every build but a
 * test build, which points them at a fake Steam on 127.0.0.1 (`src/build-options.ts`).
 */
export interface BuildSettings {
  readonly apiOrigin: string;
  readonly siteOrigins: readonly string[];
  /** `https://steamcommunity.com`: the pages the session may be on, the new-offer page, send and cancel. */
  readonly steamCommunityOrigin: string;
  /** `https://api.steampowered.com`: the two reads of the seller's offers and trades. */
  readonly steamApiOrigin: string;
  /** `https://login.steampowered.com`: opened in a tab to renew a session ahead of its end, and never asked. */
  readonly steamLoginOrigin: string;
}

declare const FLOATLINE_BUILD: BuildSettings;

export const BUILD: BuildSettings = FLOATLINE_BUILD;

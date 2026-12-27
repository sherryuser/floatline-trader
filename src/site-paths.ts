/**
 * Every page of the Floatline site the extension links to, in one place: the site's address of
 * this build (`BUILD.siteOrigins[0]`) followed by one of these. A test in Floatline's own repository
 * holds each to a route the site has, and the pairing page to the section that offers pairing.
 */
export const SITE_PATHS = {
  home: '/',
  list: '/list',
  instantSell: '/instant-sell',
  /**
   * Where the seller pairs the extension, and sees and ends its paired extensions: Account's
   * Trading setup.
   */
  accountPairing: '/account/trading-setup',
  /** The seller's sales and payouts, and everything else that moved their balance. */
  transactions: '/transactions',
  /** What Floatline keeps, for whoever wants more than the words beside a pairing code's field. */
  privacy: '/privacy',
} as const;

/** The seller's listings on the site, which say why they are hidden. */
export function listingsUrl(siteOrigin: string): string {
  return `${siteUrl(siteOrigin, SITE_PATHS.list)}?tab=mine`;
}

/** One of the seller's sales on the site, with its steps. */
export function saleUrl(siteOrigin: string, reference: string): string {
  return `${siteUrl(siteOrigin, SITE_PATHS.list)}?sale=${encodeURIComponent(reference)}`;
}

export function siteUrl(
  siteOrigin: string,
  path: (typeof SITE_PATHS)[keyof typeof SITE_PATHS],
): string {
  return path === '/' ? siteOrigin : `${siteOrigin}${path}`;
}

/**
 * The extension's manifest, built from the two addresses a build is for. Everything the extension
 * may touch is here: `test/manifest.test.ts` fails when anything is added.
 */

/** The public half of the development key, so that a development build has a fixed id. */
export const DEVELOPMENT_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA7tikEAQwglSzZh6y6fIgQgFzIMwIDhVrTg2Zgdaw9PUZaE9NbORnA5Xjg47DAcP+rcf4EKJX3Z0qUnC6ICmVmV2d98RToSIIyMKCbjApLBKShWGnQttJFOvmg58ZTpAlZ02uUJh+c4bSx1f9JyHHGTqg4C1yHWOc0xyXUdlzS1spcRXzjRaxq28gka2t1GZUHzxBLo4xcuniRKosPrR6ye3G3r/FE3FRD3CNTi24VnO31ZF/7+NnCssJm6xX0ZsUktieHq+tVJ72O4BXXAFB5uLIehMmVlNzvjkdjLMaL0O5jkXxzU38Ueaf44yQcnDpRaDF7f0nA5P//KYMJmMICQIDAQAB';

/** The id Chrome, Edge and Brave give a build carrying that key. */
export const DEVELOPMENT_EXTENSION_ID = 'mhbfobfdamjahjgdfpofbkfjffahimmp';

/** A Floatline that runs on this computer: a development build's defaults. */
export const LOCAL_BUILD = {
  apiOrigin: 'http://localhost:3200',
  siteOrigins: ['http://localhost:3100'],
} as const;

/**
 * Steam's hosts, as every build but a test build names them. The last is its sign-in, which the extension opens in a tab and
 * may neither read nor ask: with `cookies` a permission there would reach the sign-in that lasts for months.
 */
export const STEAM_HOSTS = {
  community: 'https://steamcommunity.com',
  api: 'https://api.steampowered.com',
  login: 'https://login.steampowered.com',
} as const;

export const STEAM_PAGES = {
  newTradeOffer: ['https://steamcommunity.com/tradeoffer/new/*'],
  sentOffers: [
    'https://steamcommunity.com/id/*/tradeoffers/sent*',
    'https://steamcommunity.com/profiles/*/tradeoffers/sent*',
  ],
  // The address with and without its last slash, and with a query: `inventory*` would take the inventory's history too.
  inventory: [
    'https://steamcommunity.com/id/*/inventory',
    'https://steamcommunity.com/id/*/inventory/*',
    'https://steamcommunity.com/id/*/inventory?*',
    'https://steamcommunity.com/profiles/*/inventory',
    'https://steamcommunity.com/profiles/*/inventory/*',
    'https://steamcommunity.com/profiles/*/inventory?*',
  ],
  apiKey: [
    'https://steamcommunity.com/dev/apikey',
    'https://steamcommunity.com/dev/apikey/*',
    'https://steamcommunity.com/dev/apikey?*',
  ],
} as const;

export interface ManifestSettings {
  /** Floatline's API, such as `https://api.example`: the only address of Floatline's the extension calls. */
  readonly apiOrigin: string;
  /** Floatline's site: the only pages that may hand the extension a pairing code. */
  readonly siteOrigins: readonly string[];
  /** Steam's hosts the background worker reads and sends to (`src/build-options.ts`). */
  readonly steamCommunityOrigin: string;
  readonly steamApiOrigin: string;
  readonly version: string;
  /** A store build carries no key: the store gives it its own id. */
  readonly withDevelopmentKey: boolean;
}

function origin(text: string): string {
  const url = new URL(text);
  if (url.origin !== text) throw new Error(`Not an origin: ${text}`);
  return url.origin;
}

/**
 * A host without its port, as Steam's real ones are written: a cookie has no port, so the browser
 * tells of a host's cookies only for a permission without one. Only a test build's have any.
 */
function anyPort(address: string): string {
  const { protocol, hostname } = new URL(address);
  return `${protocol}//${hostname}/*`;
}

export function buildManifest(settings: ManifestSettings) {
  const api = origin(settings.apiOrigin);
  const sites = settings.siteOrigins.map(origin);
  if (sites.length === 0) throw new Error('A build needs the site’s origin');
  const steamCommunity = origin(settings.steamCommunityOrigin);
  const steamApi = origin(settings.steamApiOrigin);
  return {
    manifest_version: 3,
    // Two that cannot be mistaken in the browser's list: a build with the key is never the store's.
    name: settings.withDevelopmentKey ? 'Floatline Trader (development)' : 'Floatline Trader',
    short_name: settings.withDevelopmentKey ? 'Floatline (dev)' : 'Floatline',
    version: settings.version,
    description:
      'When your CS2 skin sells on Floatline, the Steam trade offer goes out by itself. Float and price on your Steam inventory, too.',
    ...(settings.withDevelopmentKey ? { key: DEVELOPMENT_PUBLIC_KEY } : {}),
    minimum_chrome_version: '111',
    icons: {
      '16': 'icons/icon-16.png',
      '32': 'icons/icon-32.png',
      '48': 'icons/icon-48.png',
      '128': 'icons/icon-128.png',
    },
    action: {
      default_title: 'Floatline',
      default_popup: 'popup.html',
      default_icon: { '16': 'icons/icon-16.png', '32': 'icons/icon-32.png' },
    },
    background: { service_worker: 'background.js' },
    // `cookies`: Steam's access token is read from its own sign-in cookie, since it left Steam's
    // pages on 2026-11-24 (`src/background/steam/session.ts`): two cookies of steamcommunity.com.
    // `declarativeNetRequestWithHostAccess`: the session rules, made by the worker, that set the
    // headers Steam demands on the worker's own send and cancel requests and on nothing else
    // (`src/background/steam/referer-rule.ts`).
    permissions: [
      'alarms',
      'cookies',
      'declarativeNetRequestWithHostAccess',
      'notifications',
      'storage',
    ],
    host_permissions: [`${api}/*`, ...new Set([steamCommunity, steamApi].map(anyPort))],
    content_scripts: [
      {
        matches: [...STEAM_PAGES.newTradeOffer],
        js: ['trade-offer-agent.js'],
        world: 'MAIN',
        run_at: 'document_idle',
      },
      {
        matches: [...STEAM_PAGES.newTradeOffer],
        js: ['trade-offer-panel.js'],
        run_at: 'document_idle',
      },
      {
        matches: [...STEAM_PAGES.sentOffers],
        js: ['sent-offers-agent.js'],
        world: 'MAIN',
        run_at: 'document_idle',
      },
      {
        matches: [...STEAM_PAGES.sentOffers],
        js: ['sent-offers-panel.js'],
        run_at: 'document_idle',
      },
      {
        matches: [...STEAM_PAGES.inventory],
        js: ['inventory-overlay.js'],
        run_at: 'document_idle',
      },
      {
        matches: [...STEAM_PAGES.apiKey],
        js: ['api-key-warning.js'],
        run_at: 'document_idle',
      },
    ],
    externally_connectable: { matches: sites.map((site) => `${site}/*`) },
    content_security_policy: { extension_pages: "script-src 'self'; object-src 'self'" },
  };
}

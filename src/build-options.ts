/**
 * What a build is for, from the build's arguments. A development build may default to a Floatline that runs on this
 * computer; a store build (`--store`) must name both addresses itself, over `https:`, on public
 * hosts, or it is refused: a build for sellers must never point at a developer's machine.
 *
 * Steam's hosts are the real ones (`STEAM_HOSTS`) in a development and a store build, and cannot be changed there. Only a test build (`--test`,
 * never a store build) may point them elsewhere, and only at `http://127.0.0.1:<port>`: the fake
 * Steam the tests run, so that no test ever reaches the real one.
 */
import { LOCAL_BUILD, STEAM_HOSTS } from './manifest.ts';

export interface BuildArguments {
  readonly api: string | undefined;
  readonly sites: readonly string[] | undefined;
  readonly store: boolean;
  readonly test?: boolean;
  readonly steamCommunity?: string | undefined;
  readonly steamApi?: string | undefined;
}

export interface BuildOptions {
  readonly apiOrigin: string;
  readonly siteOrigins: readonly string[];
  readonly steamCommunityOrigin: string;
  readonly steamApiOrigin: string;
  readonly steamLoginOrigin: string;
  readonly store: boolean;
}

export type BuildOptionsResult =
  | { readonly ok: true; readonly options: BuildOptions }
  | { readonly ok: false; readonly reason: string };

function isPrivateIPv4(host: string): boolean {
  const parts = host.split('.').map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return false;
  }
  const [a = 0, b = 0] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function isPrivateIPv6(host: string): boolean {
  if (!host.startsWith('[')) return false;
  const address = host.slice(1, -1).toLowerCase();
  return (
    address === '::' ||
    address === '::1' ||
    /^f[cd][0-9a-f]{0,2}:/.test(address) ||
    /^fe[89ab][0-9a-f]?:/.test(address) ||
    address.startsWith('::ffff:')
  );
}

/** Why an address cannot be a store build's, or null when it can. */
export function storeAddressProblem(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return `${text} is not an address`;
  }
  if (url.origin !== text.replace(/\/$/, ''))
    return `${text} must be an origin alone, with no path`;
  if (url.protocol !== 'https:') return `${text} must use https:`;
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return `${text} names this machine or the local network`;
  }
  if (isPrivateIPv4(host) || isPrivateIPv6(host)) return `${text} is a loopback or private address`;
  if (!host.includes('.')) return `${text} is not a public host name`;
  return null;
}

/** A test build's fake Steam: `http://127.0.0.1:<port>` exactly, or null. */
function fakeSteamOrigin(text: string | undefined): string | null {
  if (text === undefined) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.origin !== text.replace(/\/$/, '')) return null;
  return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port !== ''
    ? url.origin
    : null;
}

function steamOrigins(
  args: BuildArguments,
): { ok: true; community: string; api: string; login: string } | { ok: false; reason: string } {
  const named = args.steamCommunity !== undefined || args.steamApi !== undefined;
  if (args.test !== true) {
    return named
      ? { ok: false, reason: 'Steam’s addresses can be changed only in a test build (--test)' }
      : { ok: true, ...STEAM_HOSTS };
  }
  const community = fakeSteamOrigin(args.steamCommunity);
  const api = fakeSteamOrigin(args.steamApi);
  if (community === null || api === null) {
    return {
      ok: false,
      reason: 'A test build needs --steam-community and --steam-api, each http://127.0.0.1:<port>',
    };
  }
  // The fake Steam is one server: its sign-in is where its pages are.
  return { ok: true, community, api, login: community };
}

export function resolveBuildOptions(args: BuildArguments): BuildOptionsResult {
  if (args.store && args.test === true) {
    return { ok: false, reason: 'A store build cannot be a test build' };
  }
  const steam = steamOrigins(args);
  if (!steam.ok) return steam;
  if (!args.store) {
    return {
      ok: true,
      options: {
        apiOrigin: new URL(args.api ?? LOCAL_BUILD.apiOrigin).origin,
        siteOrigins: (args.sites ?? LOCAL_BUILD.siteOrigins).map((site) => new URL(site).origin),
        steamCommunityOrigin: steam.community,
        steamApiOrigin: steam.api,
        steamLoginOrigin: steam.login,
        store: false,
      },
    };
  }
  if (args.api === undefined)
    return { ok: false, reason: 'A store build needs --api, named explicitly' };
  if (args.sites === undefined || args.sites.length === 0) {
    return { ok: false, reason: 'A store build needs --site, named explicitly' };
  }
  for (const address of [args.api, ...args.sites]) {
    const problem = storeAddressProblem(address);
    if (problem !== null) return { ok: false, reason: `A store build cannot be made: ${problem}` };
  }
  return {
    ok: true,
    options: {
      apiOrigin: new URL(args.api).origin,
      siteOrigins: args.sites.map((site) => new URL(site).origin),
      steamCommunityOrigin: steam.community,
      steamApiOrigin: steam.api,
      steamLoginOrigin: steam.login,
      store: true,
    },
  };
}

/** How a package from a store is held against one built here (`verify-package.ts`). */
import { isDeepStrictEqual } from 'node:util';
import { STEAM_HOSTS } from '../src/manifest.ts';

/** Every file of a package by its path. */
export type PackageFiles = ReadonlyMap<string, Uint8Array>;

/** What a store and a browser write into a manifest beside what the package had. */
export const ADDED_FIELDS: readonly string[] = ['update_url', 'key', 'differential_fingerprint'];

/** Where a store puts its signatures: passed over. */
const SIGNATURES = '_metadata/';
const ICONS = /^icons\/[^/]+\.png$/;

function manifestOf(files: PackageFiles): Record<string, unknown> | null {
  const bytes = files.get('manifest.json');
  if (bytes === undefined) return null;
  try {
    const manifest: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof manifest === 'object' && manifest !== null ? { ...manifest } : null;
  } catch {
    return null;
  }
}

/** The addresses in a list of match patterns, such as `https://api.example.com/*`. */
function originsIn(patterns: unknown): string[] {
  if (!Array.isArray(patterns)) return [];
  return patterns.flatMap((pattern: unknown) =>
    typeof pattern === 'string' && pattern.endsWith('/*') ? [pattern.slice(0, -2)] : [],
  );
}

/** Which API and site a package was built for, as its manifest says; null when it says none. */
export function addressesOf(
  files: PackageFiles,
): { readonly api: string; readonly sites: readonly string[] } | null {
  const manifest = manifestOf(files);
  if (manifest === null) return null;
  const steam: readonly string[] = Object.values(STEAM_HOSTS);
  const [api, ...others] = originsIn(manifest.host_permissions).filter(
    (host) => !steam.includes(host),
  );
  const connectable = manifest.externally_connectable;
  const sites = originsIn(
    typeof connectable === 'object' && connectable !== null
      ? Reflect.get(connectable, 'matches')
      : null,
  );
  return api === undefined || others.length > 0 || sites.length === 0 ? null : { api, sites };
}

export interface Comparison {
  /** Each file that is not this source, and how; empty when all are. */
  readonly different: readonly string[];
  readonly icons: readonly string[];
  readonly added: readonly string[];
}

export function comparePackages(published: PackageFiles, built: PackageFiles): Comparison {
  const icons: string[] = [];
  const added: string[] = [];
  const different: string[] = [];
  const paths = new Set([...published.keys(), ...built.keys()]);
  for (const path of [...paths].sort()) {
    if (path.startsWith(SIGNATURES)) continue;
    const theirs = published.get(path);
    const ours = built.get(path);
    if (theirs === undefined) different.push(`${path} is missing from the package`);
    else if (ours === undefined) different.push(`${path} is in the package alone`);
    else if (Buffer.compare(theirs, ours) === 0) continue;
    else if (ICONS.test(path)) icons.push(path);
    else if (path === 'manifest.json') {
      const manifest = manifestOf(published) ?? {};
      added.push(...ADDED_FIELDS.filter((field) => field in manifest));
      const own = Object.fromEntries(
        Object.entries(manifest).filter(([field]) => !ADDED_FIELDS.includes(field)),
      );
      if (!isDeepStrictEqual(own, manifestOf(built))) different.push(`${path} differs`);
    } else different.push(`${path} differs`);
  }
  return { different, icons, added };
}

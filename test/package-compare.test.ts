// @vitest-environment node
/** A store's package held against one built here (`scripts/package-compare.ts`). */
import { describe, expect, it } from 'vitest';
import { addressesOf, comparePackages } from '../scripts/package-compare.ts';
import { buildManifest, STEAM_HOSTS } from '../src/manifest.ts';

const MANIFEST = buildManifest({
  apiOrigin: 'https://api.example.com',
  siteOrigins: ['https://example.com', 'https://www.example.com'],
  steamCommunityOrigin: STEAM_HOSTS.community,
  steamApiOrigin: STEAM_HOSTS.api,
  version: '1.0.0',
  withDevelopmentKey: false,
});
const packed = (files: Readonly<Record<string, unknown>>) =>
  new Map(
    Object.entries(files).map(([path, content]) => [
      path,
      new TextEncoder().encode(typeof content === 'string' ? content : JSON.stringify(content)),
    ]),
  );
const BUILT = { 'manifest.json': MANIFEST, 'popup.js': 'run()', 'icons/icon-16.png': 'icon' };

describe('a package from a store', () => {
  it('says which API and site it was built for', () => {
    expect(addressesOf(packed(BUILT))).toEqual({
      api: 'https://api.example.com',
      sites: ['https://example.com', 'https://www.example.com'],
    });
    expect(addressesOf(packed({ 'popup.js': 'run()' }))).toBeNull();
    expect(addressesOf(packed({ 'manifest.json': { host_permissions: [] } }))).toBeNull();
    const another = [...MANIFEST.host_permissions, 'https://elsewhere.example/*'];
    expect(
      addressesOf(packed({ 'manifest.json': { ...MANIFEST, host_permissions: another } })),
    ).toBeNull();
  });

  it('is this source when only a store’s and a browser’s own marks differ, and those are named', () => {
    const published = {
      ...BUILT,
      'manifest.json': { ...MANIFEST, update_url: 'https://store.example', key: 'theirs' },
      'icons/icon-16.png': 'written anew',
      '_metadata/verified_contents.json': 'signatures',
    };
    expect(comparePackages(packed(published), packed(BUILT))).toEqual({
      different: [],
      icons: ['icons/icon-16.png'],
      added: ['update_url', 'key'],
    });
  });

  it('is not when a file differs, is missing or was added, or the manifest asks for more', () => {
    const published = {
      'manifest.json': { ...MANIFEST, permissions: [...MANIFEST.permissions, 'tabs'] },
      'icons/icon-16.png': 'icon',
      'extra.js': 'run()',
    };
    expect(comparePackages(packed(published), packed(BUILT)).different).toEqual([
      'extra.js is in the package alone',
      'manifest.json differs',
      'popup.js is missing from the package',
    ]);
    expect(
      comparePackages(packed({ ...BUILT, 'popup.js': 'run(1)' }), packed(BUILT)).different,
    ).toEqual(['popup.js differs']);
  });
});

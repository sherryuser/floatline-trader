// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { resolveBuildOptions } from '../src/build-options.ts';
import { buildManifest } from '../src/manifest.ts';

describe('a build’s addresses', () => {
  it('default to this computer’s for a development build', () => {
    expect(resolveBuildOptions({ api: undefined, sites: undefined, store: false })).toEqual({
      ok: true,
      options: {
        apiOrigin: 'http://localhost:3200',
        siteOrigins: ['http://localhost:3100'],
        steamCommunityOrigin: 'https://steamcommunity.com',
        steamApiOrigin: 'https://api.steampowered.com',
        steamLoginOrigin: 'https://login.steampowered.com',
        store: false,
      },
    });
  });

  it('must both be named for a store build', () => {
    expect(
      resolveBuildOptions({ api: undefined, sites: ['https://floatline.example'], store: true }),
    ).toEqual({
      ok: false,
      reason: 'A store build needs --api, named explicitly',
    });
    expect(
      resolveBuildOptions({ api: 'https://api.floatline.example', sites: undefined, store: true }),
    ).toEqual({
      ok: false,
      reason: 'A store build needs --site, named explicitly',
    });
  });

  it.each([
    ['http://api.floatline.example', 'must use https:'],
    ['https://localhost:3200', 'names this machine'],
    ['https://127.0.0.1', 'loopback or private'],
    ['https://10.1.2.3', 'loopback or private'],
    ['https://192.168.0.5', 'loopback or private'],
    ['https://172.20.0.1', 'loopback or private'],
    ['https://169.254.1.1', 'loopback or private'],
    ['https://[::1]', 'loopback or private'],
    ['https://[fd00::1]', 'loopback or private'],
    ['https://intranet', 'not a public host name'],
    ['https://api.floatline.example/v1', 'origin alone'],
  ])('refuses %s for a store build', (address, why) => {
    const api = resolveBuildOptions({
      api: address,
      sites: ['https://floatline.example'],
      store: true,
    });
    expect(!api.ok && api.reason).toContain(why);
    const site = resolveBuildOptions({
      api: 'https://api.floatline.example',
      sites: [address],
      store: true,
    });
    expect(!site.ok && site.reason).toContain(why);
  });

  it('makes a store manifest with no key and only the public addresses', () => {
    const resolved = resolveBuildOptions({
      api: 'https://api.floatline.example',
      sites: ['https://floatline.example'],
      store: true,
    });
    if (!resolved.ok) throw new Error(resolved.reason);
    const manifest = buildManifest({
      ...resolved.options,
      version: '1.0.0',
      withDevelopmentKey: false,
    });
    expect('key' in manifest).toBe(false);
    expect(manifest.host_permissions).toEqual([
      'https://api.floatline.example/*',
      'https://steamcommunity.com/*',
      'https://api.steampowered.com/*',
    ]);
    expect(manifest.externally_connectable).toEqual({ matches: ['https://floatline.example/*'] });
  });
});

describe('Steam’s addresses', () => {
  it('are the real ones in a development and a store build, and cannot be changed there', () => {
    for (const store of [false, true]) {
      const changed = resolveBuildOptions({
        api: 'https://api.floatline.example',
        sites: ['https://floatline.example'],
        store,
        steamCommunity: 'http://127.0.0.1:3392',
        steamApi: 'http://127.0.0.1:3393',
      });
      expect(changed.ok).toBe(false);
    }
  });

  it('point at a fake Steam on 127.0.0.1 only in a test build, which is never a store build', () => {
    const test = resolveBuildOptions({
      api: 'http://127.0.0.1:3391',
      sites: ['https://floatline.test'],
      store: false,
      test: true,
      steamCommunity: 'http://127.0.0.1:3392',
      steamApi: 'http://127.0.0.1:3393',
    });
    expect(test.ok && [test.options.steamCommunityOrigin, test.options.steamApiOrigin]).toEqual([
      'http://127.0.0.1:3392',
      'http://127.0.0.1:3393',
    ]);
    for (const address of [
      'https://steamcommunity.com.evil.example',
      'http://localhost:3392',
      'http://10.0.0.2:3392',
      'http://127.0.0.1',
      'http://127.0.0.1:3392/path',
    ]) {
      const refused = resolveBuildOptions({
        api: undefined,
        sites: undefined,
        store: false,
        test: true,
        steamCommunity: address,
        steamApi: 'http://127.0.0.1:3393',
      });
      expect(refused.ok).toBe(false);
    }
    expect(
      resolveBuildOptions({
        api: 'https://api.floatline.example',
        sites: ['https://floatline.example'],
        store: true,
        test: true,
        steamCommunity: 'http://127.0.0.1:3392',
        steamApi: 'http://127.0.0.1:3393',
      }).ok,
    ).toBe(false);
  });
});

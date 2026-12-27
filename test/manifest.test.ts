// @vitest-environment node
/**
 * What the extension may touch, locked: a permission, a host or a page added to the manifest
 * fails here until this list is changed too (and the README's with it).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildManifest,
  DEVELOPMENT_EXTENSION_ID,
  DEVELOPMENT_PUBLIC_KEY,
  LOCAL_BUILD,
  STEAM_HOSTS,
} from '../src/manifest.ts';
import { cancelRule, sendRule } from '../src/background/steam/referer-rule.ts';
import { VERSION } from '../src/popup/view.ts';

/** A development build, for an API and a site on this computer. */
const local = buildManifest({
  apiOrigin: LOCAL_BUILD.apiOrigin,
  siteOrigins: [...LOCAL_BUILD.siteOrigins],
  steamCommunityOrigin: STEAM_HOSTS.community,
  steamApiOrigin: STEAM_HOSTS.api,
  version: '1.0.0',
  withDevelopmentKey: true,
});

const STEAM_PAGES = [
  'https://steamcommunity.com/tradeoffer/new/*',
  ...['id', 'profiles'].flatMap((kind) =>
    ['tradeoffers/sent*', 'inventory', 'inventory/*', 'inventory?*'].map(
      (page) => `https://steamcommunity.com/${kind}/*/${page}`,
    ),
  ),
  ...['', '/*', '?*'].map((end) => `https://steamcommunity.com/dev/apikey${end}`),
];

/** The scripts a browser runs on an address: a match pattern's `*` stands for anything, a slash too. */
function scriptsOn(address: string): string[] {
  return local.content_scripts
    .filter(({ matches }) =>
      matches.some((pattern) =>
        new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`).test(
          address,
        ),
      ),
    )
    .flatMap(({ js }) => js);
}

describe('the manifest', () => {
  it('asks for storage, alarms, notifications, the header rules and Steam’s sign-in cookie, and nothing else', () => {
    expect([...local.permissions].sort()).toEqual([
      'alarms',
      'cookies',
      'declarativeNetRequestWithHostAccess',
      'notifications',
      'storage',
    ]);
    expect(Object.keys(local)).not.toContain('optional_permissions');
    expect(Object.keys(local)).not.toContain('optional_host_permissions');
  });

  it('may reach Floatline’s API, at the address it was built for, and Steam’s two hosts alone', () => {
    expect(local.host_permissions).toEqual([
      'http://localhost:3200/*',
      'https://steamcommunity.com/*',
      'https://api.steampowered.com/*',
    ]);
  });

  it('sets a Referer only on its own POSTs to Steam’s send and cancel addresses', () => {
    const offerPage =
      'https://steamcommunity.com/tradeoffer/new/?partner=4294500010&token=MadeUp12';
    const rules = [
      sendRule(STEAM_HOSTS.community, DEVELOPMENT_EXTENSION_ID, offerPage),
      cancelRule(STEAM_HOSTS.community, DEVELOPMENT_EXTENSION_ID),
    ];
    for (const rule of rules) {
      expect(rule.condition.initiatorDomains).toEqual([DEVELOPMENT_EXTENSION_ID]);
      expect(rule.condition.tabIds).toEqual([-1]);
      expect(rule.condition.requestMethods).toEqual(['post']);
      expect(rule.condition.resourceTypes).toEqual(['xmlhttprequest']);
    }
    expect(rules.map((rule) => rule.action.requestHeaders)).toEqual([
      [{ header: 'referer', operation: 'set', value: offerPage }],
      [
        {
          header: 'referer',
          operation: 'set',
          value: 'https://steamcommunity.com/my/tradeoffers/sent/',
        },
        { header: 'origin', operation: 'set', value: 'https://steamcommunity.com' },
      ],
    ]);
    const [send, cancel] = rules;
    const matches = (pattern: string | undefined, url: string) =>
      new RegExp(pattern ?? '^$').test(url);
    expect(
      matches(send?.condition.regexFilter, 'https://steamcommunity.com/tradeoffer/new/send'),
    ).toBe(true);
    expect(
      matches(
        cancel?.condition.regexFilter,
        'https://steamcommunity.com/tradeoffer/7300000002/cancel',
      ),
    ).toBe(true);
    for (const url of [
      'https://steamcommunity.com/tradeoffer/new/',
      'https://steamcommunity.com/tradeoffer/new/send?x=1',
      'https://steamcommunity.com/id/someone/tradeoffers/sent/',
      'https://steamcommunity.com.evil.example/tradeoffer/new/send',
      'https://api.steampowered.com/IEconService/GetTradeOffers/v1/',
    ]) {
      expect(rules.some((rule) => matches(rule.condition.regexFilter, url))).toBe(false);
    }
  });

  it('runs only on Steam’s trade offer, sent offers, inventory and API key pages', () => {
    const pages = new Set(local.content_scripts.flatMap((script) => script.matches));
    expect([...pages].sort()).toEqual([...STEAM_PAGES].sort());
    expect(JSON.stringify(local)).not.toContain('<all_urls>');
    expect(JSON.stringify(local)).not.toMatch(/\*:\/\/\*|https:\/\/\*\//);
  });

  it('runs on no other page of an account: not its received offers, nor its inventory’s history', () => {
    for (const account of ['id/someone', 'profiles/76561202254765730']) {
      const at = (page: string) => scriptsOn(`https://steamcommunity.com/${account}/${page}`);
      const sentOffers = ['sent-offers-agent.js', 'sent-offers-panel.js'];
      for (const page of ['tradeoffers/sent', 'tradeoffers/sent/', 'tradeoffers/sent/?history=1']) {
        expect(at(page), page).toEqual(sentOffers);
      }
      for (const page of [
        'inventory',
        'inventory/',
        'inventory?l=english',
        'inventory/?l=english',
      ]) {
        expect(at(page), page).toEqual(['inventory-overlay.js']);
      }
      for (const page of [
        ...['', 'tradeoffers', 'tradeoffers/', 'tradeoffers/?history=1', 'tradeoffers/privacy'],
        ...['inventoryhistory/', 'tradehistory/', 'edit/info'],
      ]) {
        expect(at(page), page).toEqual([]);
      }
    }
    for (const page of ['apikey', 'apikey/', 'apikey?l=english']) {
      expect(scriptsOn(`https://steamcommunity.com/dev/${page}`), page).toEqual([
        'api-key-warning.js',
      ]);
    }
    for (const page of ['', 'apikeys', 'apiterms', 'registerkey', 'revokekey']) {
      expect(scriptsOn(`https://steamcommunity.com/dev/${page}`), page).toEqual([]);
    }
  });

  it('puts exactly these scripts on exactly these pages', () => {
    expect(
      local.content_scripts.map((script) => [
        script.js.join(),
        script.matches.length,
        'world' in script ? script.world : 'ISOLATED',
      ]),
    ).toEqual([
      ['trade-offer-agent.js', 1, 'MAIN'],
      ['trade-offer-panel.js', 1, 'ISOLATED'],
      ['sent-offers-agent.js', 2, 'MAIN'],
      ['sent-offers-panel.js', 2, 'ISOLATED'],
      ['inventory-overlay.js', 6, 'ISOLATED'],
      ['api-key-warning.js', 3, 'ISOLATED'],
    ]);
  });

  it('has no request interception, no remote code and no page-reachable files', () => {
    const text = JSON.stringify(local);
    for (const word of [
      'webRequest',
      'scripting',
      'tabs',
      'debugger',
      'web_accessible_resources',
      'unsafe-eval',
      'http://*',
      'sandbox',
    ]) {
      expect(text).not.toContain(word);
    }
    // The header rule is made by the worker, scoped to its own requests; no static rule set.
    expect(text).not.toContain('declarative_net_request');
    expect(text.match(/declarativeNetRequest/g)).toHaveLength(1);
    expect(local.content_security_policy).toEqual({
      extension_pages: "script-src 'self'; object-src 'self'",
    });
  });

  it('lets only the Floatline site hand it a pairing code', () => {
    expect(local.externally_connectable).toEqual({ matches: ['http://localhost:3100/*'] });
  });

  it('has exactly these keys', () => {
    expect(Object.keys(local).sort()).toEqual(
      [
        'action',
        'background',
        'content_scripts',
        'content_security_policy',
        'description',
        'externally_connectable',
        'host_permissions',
        'icons',
        'key',
        'manifest_version',
        'minimum_chrome_version',
        'name',
        'permissions',
        'short_name',
        'version',
      ].sort(),
    );
  });

  it('gives a development build a fixed id and a name of its own, and a store build no key', () => {
    const digest = createHash('sha256')
      .update(Buffer.from(DEVELOPMENT_PUBLIC_KEY, 'base64'))
      .digest('hex')
      .slice(0, 32);
    const id = Array.from(digest, (digit) => digit)
      .map((digit) => String.fromCharCode(97 + parseInt(digit, 16)))
      .join('');
    expect(id).toBe(DEVELOPMENT_EXTENSION_ID);
    const store = buildManifest({
      apiOrigin: 'https://api.example.test',
      siteOrigins: ['https://example.test'],
      steamCommunityOrigin: STEAM_HOSTS.community,
      steamApiOrigin: STEAM_HOSTS.api,
      version: '1.0.0',
      withDevelopmentKey: false,
    });
    expect('key' in store).toBe(false);
    expect([local.name, store.name]).toEqual([
      'Floatline Trader (development)',
      'Floatline Trader',
    ]);
  });

  it('refuses an address that is not an origin', () => {
    expect(() =>
      buildManifest({
        apiOrigin: 'http://127.0.0.1:3200/api',
        siteOrigins: ['http://127.0.0.1:3100', 'http://localhost:3100'],
        steamCommunityOrigin: STEAM_HOSTS.community,
        steamApiOrigin: STEAM_HOSTS.api,
        version: '1.0.0',
        withDevelopmentKey: true,
      }),
    ).toThrow('Not an origin');
  });

  it('carries the package’s version, as the settings show it', () => {
    const packageJson: unknown = JSON.parse(
      readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../package.json'), 'utf8'),
    );
    expect(
      typeof packageJson === 'object' &&
        packageJson !== null &&
        Reflect.get(packageJson, 'version'),
    ).toBe(VERSION);
  });
});

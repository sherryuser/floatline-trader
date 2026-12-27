/**
 * The seller's day token on its way to Floatline (`steam/sight.ts`): when it is sent and to
 * whom it is not, that each goes once, and the page of Steam's that is opened when it has ended. Steam's
 * cookies are the fake Steam's (`support/fake-steam.ts`); Floatline is the stand-in (`src/api/stub.ts`).
 */
import { describe, expect, it } from 'vitest';
import { createHttpApi } from '../src/api/client.ts';
import {
  createStubWorld,
  STUB_BUYER_STEAM_ID,
  STUB_PAIRING_CODE,
  STUB_SELLER_STEAM_ID,
  stubFetch,
} from '../src/api/stub.ts';
import { createService, STEAM_SIGN_IN_PATH } from '../src/background/service.ts';
import { RENEW_AHEAD_MS } from '../src/background/steam/sight.ts';
import type { Platform } from '../src/background/service.ts';
import type { SteamSight } from '../src/contract.ts';
import { DEVELOPMENT_EXTENSION_ID } from '../src/manifest.ts';
import {
  createFakeSteam,
  FAKE_SESSION_ID,
  fakeSteamAccess,
  fakeToken,
  signInAs,
} from './support/fake-steam.ts';

const NOW = new Date('2026-12-24T12:00:00Z');
const ORIGINS = { community: 'https://steamcommunity.com', api: 'https://api.steampowered.com' };
const RENEWAL_PAGE = `${ORIGINS.community}${STEAM_SIGN_IN_PATH}`;
/** Steam's sign-in, which makes a new token whatever is left of the old one. */
const AHEAD_PAGE =
  'https://login.steampowered.com/jwt/refresh?redir=https%3A%2F%2Fsteamcommunity.com%2Fmy%2Ftradeoffers';
const WAITING: SteamSight = { state: 'waiting', since: NOW.toISOString(), hidden: false };
const ENDED: SteamSight = { state: 'ended', since: NOW.toISOString(), hidden: true };
const READ: SteamSight = { state: 'read', until: '2026-12-25T12:00:00.000Z' };

/** A paired browser of a seller; Floatline takes no token until a test says it waits for one. */
async function browser() {
  const steam = createFakeSteam(NOW);
  const world = createStubWorld(NOW, DEVELOPMENT_EXTENSION_ID);
  // No sale to follow: Steam is asked nothing by the rest of the worker.
  world.salesToFollow = [];
  const local = new Map<string, unknown>();
  const session = new Map<string, unknown>();
  const secrets = new Map<string, string>();
  const written: string[] = [];
  const tabs = { opened: [] as string[], open: new Set<number>(), hasWindow: true };
  let now = NOW;
  const kept = (map: Map<string, unknown>) => (key: string, value: unknown) => {
    written.push(`${key} ${JSON.stringify(value ?? null)}`);
    map.set(key, value);
    return Promise.resolve();
  };
  const platform: Platform = {
    readToken: () => Promise.resolve(secrets.get('token')),
    writeToken: (value) => Promise.resolve(void secrets.set('token', value)),
    removeToken: () => Promise.resolve(void secrets.delete('token')),
    readLocal: (key) => Promise.resolve(local.get(key)),
    writeLocal: kept(local),
    removeLocal: (key) => Promise.resolve(void local.delete(key)),
    readSession: (key) => Promise.resolve(session.get(key)),
    writeSession: kept(session),
    openTab: () => Promise.reject(new Error('nothing opens in front of the seller by itself')),
    openTabBehind: (url) => {
      if (!tabs.hasWindow) return Promise.resolve(null);
      tabs.opened.push(url);
      tabs.open.add(tabs.opened.length);
      return Promise.resolve(tabs.opened.length);
    },
    closeTabBehind: (id) => Promise.resolve(void tabs.open.delete(id)),
    notify: () => Promise.resolve(),
    setBadge: () => Promise.resolve(),
    setTabBadge: () => Promise.resolve(),
    browserName: () => 'Chrome on macOS',
  };
  const floatline = { reachable: true };
  /** The middle: each wait is as long as it is written. */
  const chance = { is: 0.5 };
  const asked: RequestInit[] = [];
  const answers = stubFetch(world);
  const start = () =>
    createService(
      createHttpApi('http://127.0.0.1:3200', (input, init) => {
        asked.push(init);
        return floatline.reachable
          ? answers(input, init)
          : Promise.reject(new TypeError('Failed to fetch'));
      }),
      platform,
      'https://floatline.test',
      { steam: fakeSteamAccess(steam, ORIGINS), now: () => now, chance: () => chance.is },
    );
  const service = start();
  await service.handle(
    { kind: 'pair', code: STUB_PAIRING_CODE, replace: false },
    { from: 'extension_page' },
  );
  const said = (steamSight: SteamSight | null) => {
    world.popup = { ...world.popup, steam: steamSight };
  };
  return {
    steam,
    world,
    session,
    written,
    tabs,
    service,
    floatline,
    chance,
    asked,
    /** The browser starts again: what was kept for its session is gone, and so are its tabs. */
    restarted: () => {
      session.clear();
      tabs.open.clear();
      return start();
    },
    /** What Floatline says of the seller at its next answer. */
    said,
    /** Another day: Steam's next token, in the cookie. */
    renews: () => {
      steam.accessToken = fakeToken(STUB_SELLER_STEAM_ID, { jti: `day ${String(Math.random())}` });
    },
    advance: (seconds: number) => {
      now = new Date(now.getTime() + seconds * 1000);
    },
  };
}

const sentTo = (world: Awaited<ReturnType<typeof browser>>['world']) =>
  world.steamSignIns.map((signIn) =>
    signIn.account === 'seller' ? signIn.token : 'somebody else',
  );

describe('the day token of the seller’s Steam sign-in', () => {
  it('goes to Floatline while it waits for one, once, and the next day’s when Steam makes it', async () => {
    const { service, steam, world, said, renews } = await browser();
    said(WAITING);
    await service.poll();
    const first = steam.accessToken;
    expect(sentTo(world)).toEqual([first]);
    await service.poll();
    expect(sentTo(world)).toEqual([first]);

    renews();
    await service.poll();
    expect(sentTo(world)).toEqual([first, steam.accessToken]);
    // Floatline lost it, whatever for: it says so, and has it again.
    said(WAITING);
    await service.poll();
    expect(sentTo(world)).toEqual([first, steam.accessToken, steam.accessToken]);
  });

  it('goes as the pairing is made, where the seller has something for sale', async () => {
    const { service, steam, world, said } = await browser();
    await service.handle({ kind: 'disconnect' }, { from: 'extension_page' });
    world.pairingCodes.add(STUB_PAIRING_CODE);
    said(WAITING);
    await service.handle(
      { kind: 'pair', code: STUB_PAIRING_CODE, replace: false },
      { from: 'extension_page' },
    );
    expect(sentTo(world)).toEqual([steam.accessToken]);
  });

  it('stays here while Floatline needs none or takes none, and then no page is opened either', async () => {
    const { service, steam, world, said, tabs } = await browser();
    for (const sight of [null, { state: 'not_needed' } as const]) {
      said(sight);
      await service.poll();
      steam.tokenAt.clear();
      await service.poll();
      steam.tokenAt.add('cookie');
    }
    expect(world.steamSignIns).toEqual([]);
    expect(tabs.opened).toEqual([]);
  });

  it('is all that leaves: no session id, no cookie, and it is written down nowhere', async () => {
    const { service, steam, world, said, written } = await browser();
    said(WAITING);
    await service.poll();
    const requests = world.requests.filter((request) => request.body?.includes(steam.accessToken));
    expect(requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'PUT /api/v1/extension/steam-sign-in',
    ]);
    expect(JSON.parse(requests[0]?.body ?? '')).toEqual({
      account: 'seller',
      token: steam.accessToken,
    });
    expect(JSON.stringify(world.requests)).not.toContain(FAKE_SESSION_ID);
    for (const part of steam.accessToken.split('.')) {
      expect(written.join('\n')).not.toContain(part);
    }
  });

  it('of another account never leaves: Floatline is told somebody else is signed in, once, and no more', async () => {
    const { service, steam, world, said } = await browser();
    signInAs(steam, STUB_BUYER_STEAM_ID);
    said(WAITING);
    await service.poll();
    await service.poll();
    expect(world.steamSignIns).toEqual([{ account: 'somebody_else' }]);
    expect(JSON.stringify(world.requests.at(-1))).not.toContain(STUB_BUYER_STEAM_ID);

    // The seller is back.
    signInAs(steam, STUB_SELLER_STEAM_ID);
    await service.poll();
    expect(sentTo(world)).toEqual(['somebody else', steam.accessToken]);
  });

  it.each([
    [
      'says it is of another account than the cookie does',
      { of: STUB_BUYER_STEAM_ID, aud: ['web:community'] },
    ],
    ['is of Steam’s store', { of: STUB_SELLER_STEAM_ID, aud: ['web:store'] }],
    ['could renew itself', { of: STUB_SELLER_STEAM_ID, aud: ['web:community', 'renew'] }],
  ])('that %s stays here', async (_, { of, aud }) => {
    const { service, steam, world, said } = await browser();
    steam.staleTokens.set('cookie', fakeToken(of, { aud }));
    said(WAITING);
    await service.poll();
    expect(world.steamSignIns).toEqual([]);
  });

  it.each([
    [
      'did not take it: five minutes on, fifteen, an hour, then every three',
      'refused',
      [0, 5, 20, 80, 260, 440],
    ],
    [
      'gave no answer: five minutes on, fifteen, then every hour',
      'silent',
      [0, 5, 20, 80, 140, 200, 260, 320, 380, 440],
    ],
  ] as const)('is sent again after Steam %s; no page opens for it', async (_, says, minutes) => {
    const { service, world, said, tabs, advance } = await browser();
    said(WAITING);
    world.steamSaysOf = () => says;
    const sentAt: number[] = [];
    for (let minute = 0; minute <= 8 * 60; minute += 1) {
      const before = world.steamSignIns.length;
      await service.poll();
      if (world.steamSignIns.length > before) sentAt.push(minute);
      advance(60);
    }
    expect(sentAt).toEqual(minutes);
    expect(tabs.opened).toEqual([]);

    // Steam takes it after all.
    world.steamSaysOf = () => 'taken';
    advance(180 * 60);
    await service.poll();
    expect(world.popup.steam).toMatchObject({ state: 'read' });
  });

  it.each([
    [0, 4],
    [0.999, 6],
  ])('comes back a fifth sooner or later than that, by chance (%s)', async (by, minutes) => {
    const { service, world, said, advance, chance } = await browser();
    chance.is = by;
    said(WAITING);
    world.steamSaysOf = () => 'silent';
    await service.poll();
    advance((minutes - 1) * 60);
    await service.poll();
    expect(world.steamSignIns).toHaveLength(1);
    advance(60);
    await service.poll();
    expect(world.steamSignIns).toHaveLength(2);
  });

  it('is sent at once where Floatline waits for one anew, and waits its time where it still waits as before', async () => {
    const { service, world, said, advance } = await browser();
    said(WAITING);
    world.steamSaysOf = () => 'refused';
    await service.poll();
    said({ state: 'refused', since: NOW.toISOString(), hidden: false });
    advance(5 * 60);
    await service.poll();
    advance(60);
    await service.poll();
    expect(world.steamSignIns).toHaveLength(2);
    // Steam lets Floatline in again: it says since when it waits.
    const anew: SteamSight = { state: 'waiting', since: '2026-12-24T12:06:00.000Z', hidden: true };
    said(anew);
    world.steamSaysOf = () => 'silent';
    await service.poll();
    expect(world.steamSignIns).toHaveLength(3);
    said(anew);
    advance(4 * 60);
    await service.poll();
    expect(world.steamSignIns).toHaveLength(3);
    advance(60);
    await service.poll();
    expect(world.steamSignIns).toHaveLength(4);
  });

  it('counts a new token’s refusals from the first, and does not send one whose own end has come', async () => {
    const { service, steam, world, said, renews, tabs } = await browser();
    said(WAITING);
    world.steamSaysOf = () => 'refused';
    await service.poll();
    renews();
    await service.poll();
    expect(world.steamSignIns).toHaveLength(2);

    steam.staleTokens.set(
      'cookie',
      fakeToken(STUB_SELLER_STEAM_ID, { exp: Math.floor(NOW.getTime() / 1000) - 60 }),
    );
    await service.poll();
    expect(world.steamSignIns).toHaveLength(2);
    expect(tabs.opened).toEqual([RENEWAL_PAGE]);
  });

  it('goes to Floatline’s own address or nowhere: no answer sends it on', async () => {
    const { service, said, asked } = await browser();
    said(WAITING);
    await service.poll();
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((init) => init.redirect === 'error')).toBe(true);
  });
});

describe('before the day is over', () => {
  const HOUR = 3_600;
  /** Floatline has this day's token, which is good for so many more seconds. */
  async function withLeft(seconds: number) {
    const context = await browser();
    const { service, steam, said } = context;
    steam.accessToken = fakeToken(STUB_SELLER_STEAM_ID, { exp: NOW.getTime() / 1000 + seconds });
    said(WAITING);
    await service.poll();
    said(READ);
    return context;
  }

  it('Steam makes the next one behind the seller’s tab an hour ahead, and Floatline has it at once: never without one', async () => {
    const { service, steam, world, tabs, advance, renews } = await withLeft(2 * HOUR);
    await service.poll();
    advance(HOUR - 1);
    await service.poll();
    expect(tabs.opened).toEqual([]);
    advance(1);
    await service.poll();
    expect(tabs.opened).toEqual([AHEAD_PAGE]);
    expect(RENEW_AHEAD_MS).toBe(HOUR * 1000);

    renews();
    await service.steamSignedIn();
    expect(sentTo(world)).toHaveLength(2);
    expect(sentTo(world).at(-1)).toBe(steam.accessToken);
    expect(tabs.open.size).toBe(0);
    // The new one's own end is a day away.
    await service.poll();
    expect(tabs.opened).toHaveLength(1);
  });

  it('it is tried once for each token, and where it brought nothing the end of the day has its own try', async () => {
    const { service, tabs, advance, said, restarted } = await withLeft(HOUR);
    for (let minute = 0; minute < 5; minute += 1) {
      await service.poll();
      advance(60);
    }
    expect(tabs.opened).toEqual([AHEAD_PAGE]);
    expect(tabs.open.size).toBe(0);
    await restarted().poll();
    expect(tabs.opened).toHaveLength(1);
    advance(HOUR);
    said(ENDED);
    await service.poll();
    expect(tabs.opened).toEqual([AHEAD_PAGE, RENEWAL_PAGE]);
  });

  it('nothing is opened for a seller Floatline does not ask about', async () => {
    const { service, said, tabs } = await withLeft(HOUR);
    said({ state: 'not_needed' });
    await service.poll();
    expect(tabs.opened).toEqual([]);
  });
});

describe('when the day is over', () => {
  it('opens Steam’s page behind the seller’s, sends the token it brings, and closes the page', async () => {
    const { service, steam, world, said, renews, tabs } = await browser();
    said(WAITING);
    await service.poll();
    said(ENDED);
    await service.poll();
    expect(tabs.opened).toEqual([RENEWAL_PAGE]);
    expect(tabs.open.size).toBe(1);

    renews();
    await service.steamSignedIn();
    expect(sentTo(world).at(-1)).toBe(steam.accessToken);
    expect(world.steamSignIns).toHaveLength(2);
    expect(tabs.open.size).toBe(0);
  });

  it('opens it once for each token that ended, and closes it when it brought nothing', async () => {
    const { service, said, tabs, advance } = await browser();
    said(WAITING);
    await service.poll();
    said(ENDED);
    await service.poll();
    advance(60);
    await service.poll();
    expect(tabs.open.size).toBe(0);
    for (let minute = 0; minute < 5; minute += 1) {
      advance(60);
      await service.poll();
    }
    expect(tabs.opened).toHaveLength(1);
  });

  it('opens it too where closing the browser dropped the cookie, once a window is open; not while Floatline has a good token', async () => {
    const { steam, world, said, tabs, restarted } = await browser();
    steam.tokenAt.clear();
    said(READ);
    for (let day = 0; day < 3; day += 1) await restarted().poll();
    expect(tabs.opened).toEqual([]);

    said(ENDED);
    tabs.hasWindow = false;
    await restarted().poll();
    expect(tabs.opened).toEqual([]);
    tabs.hasWindow = true;
    // Once for that end, however often the browser starts after it.
    for (let start = 0; start < 3; start += 1) await restarted().poll();
    expect(tabs.opened).toEqual([RENEWAL_PAGE]);
    said({ ...ENDED, since: '2026-12-25T12:00:00.000Z' });
    await restarted().poll();
    expect(tabs.opened).toHaveLength(2);
    expect(world.steamSignIns).toEqual([]);
  });

  it('opens it once for each time the seller is waited for, not once for ever', async () => {
    const { steam, said, tabs, restarted } = await browser();
    steam.tokenAt.clear();
    said(WAITING);
    for (let start = 0; start < 3; start += 1) await restarted().poll();
    expect(tabs.opened).toEqual([RENEWAL_PAGE]);
    // Sold out, listed again some days on, and signed out of Steam again.
    said({ state: 'waiting', since: '2026-12-29T12:00:00.000Z', hidden: false });
    for (let start = 0; start < 3; start += 1) await restarted().poll();
    expect(tabs.opened).toHaveLength(2);
  });

  it('closes the page though Floatline does not answer, and as the extension is disconnected', async () => {
    const { service, said, tabs, advance, floatline, world } = await browser();
    said(WAITING);
    await service.poll();
    said(ENDED);
    await service.poll();
    expect(tabs.open.size).toBe(1);
    floatline.reachable = false;
    advance(60);
    await service.poll();
    expect(tabs.open.size).toBe(0);

    floatline.reachable = true;
    world.popup = { ...world.popup, steam: { ...ENDED, since: '2026-12-25T12:00:00.000Z' } };
    const opened = tabs.opened.length;
    // Its cookie is gone as well: that end's own page.
    await service.handle({ kind: 'disconnect' }, { from: 'extension_page' });
    world.pairingCodes.add(STUB_PAIRING_CODE);
    await service.handle(
      { kind: 'pair', code: STUB_PAIRING_CODE, replace: false },
      { from: 'extension_page' },
    );
    said(ENDED);
    await service.poll();
    expect(tabs.opened.length).toBeGreaterThan(opened);
    expect(tabs.open.size).toBe(1);
    await service.handle({ kind: 'disconnect' }, { from: 'extension_page' });
    expect(tabs.open.size).toBe(0);
  });

  it('a cookie changed over and over to what it was asks nobody anything', async () => {
    const { service, world, said } = await browser();
    said(WAITING);
    await service.poll();
    const before = world.requests.length;
    for (let change = 0; change < 50; change += 1) await service.steamSignedIn();
    expect(world.requests.length).toBe(before);
  });
});

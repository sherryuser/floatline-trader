// @vitest-environment node
/**
 * Where Steam's session is read from (`steam/session.ts`), against the fake Steam: each place
 * holding the token or not, the wrong account, signed out, the order, what is remembered, and a
 * place that stops working in the middle of a session.
 */
import { describe, expect, it } from 'vitest';
import { createSteamSessions, STEAM_SESSION_SOURCES } from '../src/background/steam/session.ts';
import type { SessionMemory } from '../src/background/steam/session.ts';
import { readSignInCookies } from '../src/background/steam/answers.ts';
import { Sealed } from '../src/background/steam/sealed.ts';
import { createSteamWeb } from '../src/background/steam/web.ts';
import { STUB_SELLER_STEAM_ID } from '../src/api/stub.ts';
import {
  createFakeSteam,
  endSession,
  FAKE_ACCESS_TOKEN,
  FAKE_SESSION_ID,
  fakeSteamAccess,
  fakeToken,
  OTHER_STEAM_ID,
  signInAs,
} from './support/fake-steam.ts';
import type { FakeSteamWorld, TokenPlace } from './support/fake-steam.ts';

const NOW = new Date('2026-12-20T12:00:00Z');
/** Remembers nothing. */
const FORGETFUL = {
  read: () => Promise.resolve({ source: null, ended: null }),
  write: () => Promise.resolve(),
};
const ORIGINS = { community: 'https://steamcommunity.com', api: 'https://api.steampowered.com' };

function sessionsOf(steam: FakeSteamWorld, start: Partial<SessionMemory> = {}) {
  let memory: SessionMemory = { source: null, ended: null, ...start };
  const access = fakeSteamAccess(steam, ORIGINS);
  const web = createSteamWeb(access.requests(null));
  const sessions = createSteamSessions({
    places: { signInPage: (path) => web.signInPage(path), cookies: access.cookies },
    memory: {
      read: () => Promise.resolve(memory),
      write: (next) => {
        memory = next;
        return Promise.resolve();
      },
    },
  });
  return { ...sessions, memory: () => memory };
}

function world(...places: readonly TokenPlace[]): FakeSteamWorld {
  const steam = createFakeSteam(NOW);
  steam.tokenAt = new Set(places);
  return steam;
}

function asked(steam: FakeSteamWorld): string[] {
  return steam.requests.map((request) => request.path);
}

describe('the places Steam’s session is read from', () => {
  it('are tried in this order', () => {
    expect(STEAM_SESSION_SOURCES.map((source) => source.id)).toEqual([
      'cookie',
      'trade_history_page',
      'profile_edit_page',
      'home_page',
    ]);
  });

  it('the cookie alone completes it, and Steam is asked for no page', async () => {
    const steam = world('cookie');
    const sessions = sessionsOf(steam);
    const look = await sessions.look();
    expect(look).toMatchObject({ state: 'signed_in', source: 'cookie' });
    if (look.state !== 'signed_in') return;
    expect(look.session.steamId).toBe(STUB_SELLER_STEAM_ID);
    expect(look.session.accessToken.reveal()).toBe(FAKE_ACCESS_TOKEN);
    expect(look.session.sessionId.reveal()).toBe(FAKE_SESSION_ID);
    expect(asked(steam)).toEqual([]);
    expect(sessions.memory().source).toBe('cookie');
  });

  for (const [place, source, path] of [
    ['trade_history', 'trade_history_page', '/my/tradehistory/'],
    ['profile_edit', 'profile_edit_page', '/my/edit/info'],
    // Its page is read with the cookie's, which is where the token is then found.
    ['home', 'cookie', '/'],
  ] as const) {
    it(`a token only on ${path} is found there, and that place is asked first the next time`, async () => {
      const steam = world(place);
      const sessions = sessionsOf(steam);
      expect(await sessions.look()).toMatchObject({ state: 'signed_in', source });
      expect(sessions.memory().source).toBe(source);
      steam.requests.length = 0;
      expect(await sessions.look()).toMatchObject({ state: 'signed_in', source });
      expect(asked(steam)).toEqual([path]);
    });
  }

  it('says signed out at the first place that says so, and asks no other', async () => {
    const steam = world('cookie');
    steam.signedIn = null;
    expect(await sessionsOf(steam).look()).toEqual({ state: 'signed_out' });
    expect(asked(steam)).toEqual(['/']);
  });

  it('names the account signed in, whoever it is: the caller decides whether it is the seller', async () => {
    const steam = world('cookie');
    signInAs(steam, OTHER_STEAM_ID);
    const look = await sessionsOf(steam).look();
    expect(look.state === 'signed_in' && look.session.steamId).toBe(OTHER_STEAM_ID);
  });

  it('never takes a token that names another account than the one signed in', async () => {
    const steam = world('cookie', 'trade_history');
    steam.staleTokens.set('cookie', fakeToken(OTHER_STEAM_ID));
    expect(await sessionsOf(steam).look()).toMatchObject({
      state: 'signed_in',
      source: 'trade_history_page',
    });
  });

  it('says it cannot read the session when Steam is signed in and no place holds a token', async () => {
    const steam = world();
    const sessions = sessionsOf(steam, { source: 'trade_history_page' });
    expect(await sessions.look()).toEqual({
      state: 'unreadable',
      steamId: STUB_SELLER_STEAM_ID,
    });
    expect(new Set(asked(steam))).toEqual(new Set(['/my/tradehistory/', '/', '/my/edit/info']));
    expect(sessions.memory()).toEqual({ source: null, ended: null });
  });

  it('says Steam did not answer when it did not', async () => {
    const sessions = createSteamSessions({
      places: {
        signInPage: () => Promise.resolve({ ok: false, failure: { kind: 'unreachable' } }),
        cookies: () => Promise.resolve(readSignInCookies(null, null)),
      },
      memory: FORGETFUL,
    });
    expect(await sessions.look()).toEqual({ state: 'unavailable' });
  });

  it('a page the browser may not follow does not stop the look: another place still answers', async () => {
    const steam = world('trade_history');
    steam.redirects.set('/', 'https://login.steampowered.example/');
    expect(await sessionsOf(steam).look()).toMatchObject({
      state: 'signed_in',
      source: 'trade_history_page',
    });
  });

  it('says the session ended when every page is sent to Steam’s sign-in, and never that Steam did not answer', async () => {
    const steam = world('cookie');
    const sessions = sessionsOf(steam);
    endSession(steam, 'https://login.steampowered.example');
    // The cookie still holds the old token: only Steam can say that it has ended.
    const look = await sessions.look();
    if (look.state !== 'signed_in') throw new Error('not signed in');
    expect(await sessions.look(look.session.accessToken)).toEqual({ state: 'ended' });
    steam.tokenAt.clear();
    expect(await sessions.look()).toEqual({ state: 'ended' });
  });

  it('asks little of a session found ended, until its token changes', async () => {
    const steam = world('cookie');
    const sessions = sessionsOf(steam);
    endSession(steam, 'https://login.steampowered.example');
    const refused = async () => {
      const look = await sessions.look();
      if (look.state !== 'signed_in') throw new Error('not signed in');
      return look.session.accessToken;
    };
    expect(await sessions.look(await refused())).toEqual({ state: 'ended' });
    expect(sessions.memory().ended).not.toBeNull();
    expect(JSON.stringify(sessions.memory())).not.toContain(FAKE_ACCESS_TOKEN);
    // The same token, refused again: no page of Steam's is asked for.
    steam.requests.length = 0;
    expect(await sessions.look(await refused())).toEqual({ state: 'ended' });
    expect(asked(steam)).toEqual([]);
    expect(await sessions.renewed()).toBe(false);
    // With no token there at all, one page is.
    steam.tokenAt.clear();
    expect(await sessions.look()).toEqual({ state: 'ended' });
    steam.requests.length = 0;
    expect(await sessions.look()).toEqual({ state: 'ended' });
    expect(asked(steam)).toEqual(['/']);
    expect(await sessions.renewed()).toBe(false);
    // Steam renewed it: found at once, and once Steam takes it nothing of the end is remembered.
    steam.tokenAt.add('cookie');
    steam.staleTokens.clear();
    expect(await sessions.renewed()).toBe(true);
    expect(await sessions.look()).toMatchObject({ state: 'signed_in' });
    await sessions.taken();
    expect(sessions.memory().ended).toBeNull();
  });

  it('one dropped request to a page of Steam’s that redirects within Steam ends nothing', async () => {
    const steam = world();
    steam.myPagesRedirect = true;
    steam.drops = ['/my/tradehistory/', '/my/edit/info'];
    expect(await sessionsOf(steam).look()).toEqual({
      state: 'unreadable',
      steamId: STUB_SELLER_STEAM_ID,
    });
    // Nor does a token that is there go unfound for it.
    steam.tokenAt.add('trade_history');
    steam.drops = ['/my/tradehistory/'];
    expect(await sessionsOf(steam).look()).toMatchObject({
      state: 'signed_in',
      source: 'trade_history_page',
    });
  });

  it('a home page that redirects with a good session costs a look and no more: the cookies are enough', async () => {
    const steam = world('trade_history');
    steam.myPagesRedirect = true;
    steam.redirects.set('/', 'https://login.steampowered.example/');
    const sessions = sessionsOf(steam);
    // Only Steam's home page tells a page that goes on within Steam from one sent to its sign-in.
    expect(await sessions.look()).toEqual({ state: 'ended' });
    steam.requests.length = 0;
    expect(await sessions.look()).toEqual({ state: 'ended' });
    expect(asked(steam)).toEqual(['/']);
    steam.tokenAt.add('cookie');
    steam.requests.length = 0;
    expect(await sessions.look()).toMatchObject({ state: 'signed_in', source: 'cookie' });
    expect(asked(steam)).toEqual([]);
  });

  it('where Steam renews the cookie on the way, takes the new token at once', async () => {
    const steam = world('cookie');
    const old = fakeToken(STUB_SELLER_STEAM_ID, { jti: 'yesterday' });
    steam.staleTokens.set('cookie', old);
    const access = fakeSteamAccess(steam, ORIGINS);
    const web = createSteamWeb(access.requests(null));
    const sessions = createSteamSessions({
      places: {
        signInPage: async (path) => {
          const page = await web.signInPage(path);
          steam.staleTokens.clear();
          return page;
        },
        cookies: access.cookies,
      },
      memory: FORGETFUL,
    });
    const look = await sessions.look(new Sealed(old));
    expect(look.state === 'signed_in' && look.session.accessToken.reveal()).toBe(FAKE_ACCESS_TOKEN);
    expect(asked(steam)).toEqual(['/']);
  });

  it('a token Steam has just refused is passed over wherever it is, and another place’s is taken', async () => {
    const steam = world('cookie', 'trade_history');
    const refused = fakeToken(STUB_SELLER_STEAM_ID, { jti: 'refused' });
    steam.staleTokens.set('cookie', refused);
    const sessions = sessionsOf(steam);
    const first = await sessions.look();
    if (first.state !== 'signed_in') throw new Error('not signed in');
    expect(first.session.accessToken.reveal()).toBe(refused);
    expect(await sessions.look(first.session.accessToken)).toMatchObject({
      state: 'signed_in',
      source: 'trade_history_page',
    });
    expect(sessions.memory().source).toBe('trade_history_page');
  });
});

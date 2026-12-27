/**
 * Where the seller's Steam session is read from. Steam has moved its access token before (its home
 * page lost it on 2026-11-24), so the places are one list, tried in order: the day Steam moves it
 * again, `STEAM_SESSION_SOURCES` is what changes and nothing else.
 *
 * The first place that completes a session is used, and remembered (its name, never a value) until
 * the browser closes, so that the next piece of work starts there. A place may give only part (a
 * page with the session id and no token); the parts are put together as long as they are the same
 * account's. When no place completes it, the answer says which of four things is true: no one is
 * signed in; the session has ended and only a page opened in a tab renews it; Steam is there and
 * this version cannot read the session; or Steam did not answer.
 *
 * Whether a token is still good is Steam's to say: this computer's clock is not asked.
 */
import type { SteamSignIn, SteamToken } from './answers.ts';
import { markOf } from './sealed.ts';
import type { SteamSecret } from './sealed.ts';
import type { SteamResult } from './web.ts';

/** The seller's Steam session, in the worker's memory only, for one piece of work. */
export interface SteamSession {
  readonly steamId: string;
  readonly sessionId: SteamSecret;
  readonly accessToken: SteamSecret;
}

/** What a source may ask the browser for. */
export interface SteamPlaces {
  /** What a page of `steamcommunity.com` says of the session. */
  readonly signInPage: (path: string) => Promise<SteamResult<SteamSignIn>>;
  /** What the browser's own cookies of `steamcommunity.com` say of it. */
  readonly cookies: () => Promise<SteamSignIn>;
}

export interface SteamSessionSource {
  /** What is remembered of it. */
  readonly id: string;
  /** `refused`: a token Steam has just refused, so that a source can look for a newer one. */
  readonly read: (
    places: SteamPlaces,
    refused: SteamSecret | null,
  ) => Promise<SteamResult<SteamSignIn>>;
}

function notRefused(token: SteamToken | null, refused: SteamSecret | null): SteamToken | null {
  return token === null || (refused !== null && token.secret.same(refused)) ? null : token;
}

/**
 * The browser's own sign-in cookie, which is what Steam itself goes by. Without a token Steam
 * takes there, the home page is asked for: it says when no one is signed in, and where Steam
 * renews the cookie on the way the cookie is looked at once more. (Steam is thought to renew it
 * through its sign-in host, where this extension's own request is stopped: `sent_away`.)
 */
const cookieSource: SteamSessionSource = {
  id: 'cookie',
  read: async (places, refused) => {
    const first = await places.cookies();
    if (notRefused(first.token, refused) !== null && first.sessionId !== null) {
      return { ok: true, value: first };
    }
    const home = await places.signInPage('/');
    if (!home.ok || home.value.account.state === 'signed_out') return home;
    const page = home.value;
    const renewed = await places.cookies();
    return {
      ok: true,
      value: {
        account: page.account.state === 'signed_in' ? page.account : renewed.account,
        sessionId: page.sessionId ?? renewed.sessionId,
        token: notRefused(renewed.token, refused) ?? page.token,
      },
    };
  },
};

function pageSource(id: string, path: string): SteamSessionSource {
  return { id, read: (places) => places.signInPage(path) };
}

/** In the order they are tried. */
export const STEAM_SESSION_SOURCES: readonly SteamSessionSource[] = [
  // Where Steam keeps it since 2026-11-24.
  cookieSource,
  // Held it too before that.
  pageSource('trade_history_page', '/my/tradehistory/'),
  // Said to hold it, in public notes on Steam's Web API.
  pageSource('profile_edit_page', '/my/edit/info'),
  // Where Steam kept it until 2026-11-24.
  pageSource('home_page', '/'),
];

export type SteamSessionLook =
  | { readonly state: 'signed_in'; readonly session: SteamSession; readonly source: string }
  | { readonly state: 'signed_out' }
  /** The session's token has ended, or is gone, and only Steam's own page in a tab renews it. */
  | { readonly state: 'ended' }
  /** Steam answers, and no source gives a session this version can use. `steamId`: whose it is, if said. */
  | { readonly state: 'unreadable'; readonly steamId: string | null }
  | { readonly state: 'unavailable' };

/** What is remembered of the session until the browser closes: never a value of it. */
export interface SessionMemory {
  /** The name of the source that worked last. */
  readonly source: string | null;
  /** The mark of the token the session was found ended with, or `NO_TOKEN`; null while it has not. */
  readonly ended: string | null;
}

const NO_TOKEN = 'none';

export interface SteamSessionDeps {
  readonly places: SteamPlaces;
  readonly memory: {
    readonly read: () => Promise<SessionMemory>;
    readonly write: (memory: SessionMemory) => Promise<void>;
  };
  readonly sources?: readonly SteamSessionSource[];
}

export function createSteamSessions(deps: SteamSessionDeps) {
  const sources = deps.sources ?? STEAM_SESSION_SOURCES;

  function inOrder(remembered: string | null): readonly SteamSessionSource[] {
    const first = sources.filter((source) => source.id === remembered);
    return [...first, ...sources.filter((source) => source.id !== remembered)];
  }

  /**
   * The session, from the first sources that complete it. `refused`: a token Steam refused.
   *
   * A session found ended stays so until its token changes, and until then little is asked: Steam's
   * API once, by the caller, with the token there is; and with none, one page.
   */
  async function look(refused: SteamSecret | null = null): Promise<SteamSessionLook> {
    const memory = await deps.memory.read();
    const mark = refused === null ? NO_TOKEN : markOf(refused);
    const asBefore = memory.ended === mark;
    if (asBefore && refused !== null) return { state: 'ended' };
    let steamId: string | null = null;
    let sessionId: SteamSecret | null = null;
    let token: { readonly secret: SteamSecret; readonly source: string } | null = null;
    let answered = false;
    // A token Steam refuses has ended, whatever the pages then say.
    let ended = refused !== null;
    for (const source of inOrder(memory.source)) {
      const read = await source.read(deps.places, refused);
      if (!read.ok) {
        // Refused before any place named an account: signed out.
        if (read.failure.kind === 'session_ended' && steamId === null) {
          return { state: 'signed_out' };
        }
        // Whatever stopped this place, another may still answer.
        if (read.failure.kind === 'sent_away') {
          ended = true;
          if (asBefore) return { state: 'ended' };
        }
        continue;
      }
      answered = true;
      const { account } = read.value;
      if (account.state === 'signed_out') return { state: 'signed_out' };
      const found = notRefused(read.value.token, refused);
      const named = account.state === 'signed_in' ? account.steamId : (found?.steamId ?? null);
      if (named !== null && named !== steamId) {
        // Another account than the parts so far: the browser changed accounts between two reads.
        steamId = named;
        sessionId = null;
        token = null;
      }
      sessionId = read.value.sessionId ?? sessionId;
      if (found !== null && (found.steamId === null || found.steamId === steamId)) {
        token = { secret: found.secret, source: source.id };
      }
      if (steamId === null || sessionId === null || token === null) continue;
      await deps.memory.write({ ...memory, source: token.source });
      return {
        state: 'signed_in',
        session: { steamId, sessionId, accessToken: token.secret },
        source: token.source,
      };
    }
    await deps.memory.write({ source: null, ended: ended ? mark : null });
    if (ended) return { state: 'ended' };
    return answered ? { state: 'unreadable', steamId } : { state: 'unavailable' };
  }

  /** Steam took the session's token: it has not ended, whatever was found before. */
  async function taken(): Promise<void> {
    const memory = await deps.memory.read();
    if (memory.ended !== null) await deps.memory.write({ ...memory, ended: null });
  }

  /** Whether the browser holds a token now that the session was not found ended with. */
  async function renewed(): Promise<boolean> {
    const { token } = await deps.places.cookies();
    return token !== null && markOf(token.secret) !== (await deps.memory.read()).ended;
  }

  return { look, taken, renewed };
}

export type SteamSessions = ReturnType<typeof createSteamSessions>;

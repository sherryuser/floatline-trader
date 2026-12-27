/**
 * Lets Floatline see the seller's sales on Steam: **the one file that sends anything of their
 * Steam session to Floatline**, and all it sends is the day token of their sign-in, in one request
 * (`test/steam-session-leak.test.ts` names it). Never the session id, a cookie, or the sign-in that lasts for
 * months, which this extension cannot reach.
 *
 * - **Only while Floatline asks for one** (`SteamSight`), which is the server's to say: while the seller has something for sale
 *   or a sale under way, and for an hour after they try to list an item without a float.
 * - **Only the seller's own**: the browser's cookie and the token both name the account, and either one naming
 *   another stops it here. Then Floatline is told that Steam here is somebody else, and nothing of whom.
 * - **Each token once**: again only when Floatline says it has none, and, while its own end has not come, a while after
 *   Steam did not take it or gave no answer (`TRY_AGAIN_AFTER_MS`): Steam does not say whether it refuses the token or
 *   us, and one that is silent or limits Floatline is not helped by every seller's browser asking each minute. At once
 *   where Floatline waits for one anew: Steam lets it in again.
 * - **When it has ended**, Steam makes the next one as one of its pages opens in a tab. So one is opened behind
 *   the seller's own, never in front of it, and closed again; once for each token that ended and each wait for one,
 *   whatever browser starts come between, and never while Floatline still has a good one.
 * - **An hour before it ends** (`RENEW_AHEAD_MS`), once for each token too, the page of Steam's sign-in that makes a new one
 *   whatever is left of the old, so that a seller whose browser is open is never without one. Steam's other pages leave a token
 *   that is still good as it is.
 */
import { z } from 'zod';
import type { ApiFailure, FloatlineApi } from '../../api/client.ts';
import type { SteamSight } from '../../contract.ts';
import { CHANGED_KEYS } from '../../messages.ts';
import type { SteamSignIn } from './answers.ts';
import { markOf } from './sealed.ts';

/** What is known while the browser runs, and what outlives its restarts. Marks only: never a token. */
export const SIGHT_KEY = CHANGED_KEYS.renewal;
export const SIGHT_KEPT_KEY = 'steamSightKept';
/** Longer than Steam takes to renew on its way through its pages; the next minute's poll closes it. */
export const RENEWAL_TAKES_MS = 30_000;
const MINUTE = 60_000;
/**
 * How long before its end a token is renewed: long enough for all that may go wrong once and be tried again before anybody is
 * hidden for it (Steam giving Floatline no answer about the new one, asked again after five minutes and fifteen; a browser shut
 * for a while), and little of the day the token lasts.
 */
export const RENEW_AHEAD_MS = 60 * MINUTE;
/**
 * How long after each time Steam did not take one token it is sent again; the last, over and over, until it ends. Once it
 * refused it, up to three hours. Where it gave no answer, or told Floatline to ask less, no longer than one: that ends
 * by itself, and a seller is not to stay unseen for hours after it has.
 */
export const TRY_AGAIN_AFTER_MS = {
  steam_token_refused: [5 * MINUTE, 15 * MINUTE, 60 * MINUTE, 180 * MINUTE],
  steam_unavailable: [5 * MINUTE, 15 * MINUTE, 60 * MINUTE],
} as const;
/** Floatline's word for a token Steam did not take. */
type NotTaken = keyof typeof TRY_AGAIN_AFTER_MS;
const isNotTaken = (code: string): code is NotTaken => Object.hasOwn(TRY_AGAIN_AFTER_MS, code);
/** Each of those a fifth shorter or longer, by chance, so that a thousand browsers do not come back together. */
export const GIVE_OR_TAKE = 0.2;
/** Steam's own word for the site a token is good on. */
const COMMUNITY = 'web:community';
/** What stands for the token of a browser that holds none. */
const NO_TOKEN = 'none';

const memorySchema = z.object({
  /** The mark of the token this browser held at the last look. */
  looked: z.string().nullable(),
  /** The mark of the token Floatline took. */
  sent: z.string().nullable(),
  /** The page opened to renew one, while it is open. */
  tab: z.object({ id: z.number(), openedAt: z.number() }).nullable(),
});
type Memory = z.infer<typeof memorySchema>;
const NOTHING: Memory = { looked: null, sent: null, tab: null };

const keptSchema = z.object({
  /** Which ended token a page was last opened for. */
  renewed: z.string().nullable(),
  /** And which one was last renewed ahead of its end. */
  ahead: z.string().nullable().default(null),
  /**
   * The mark of the token Steam did not take, how often, and when it is sent again; and since when Floatline had waited
   * for one when it was sent (null: it did not say that it waits).
   */
  notTaken: z
    .object({
      ...{ mark: z.string(), times: z.number(), again: z.number() },
      waitedSince: z.string().nullable(),
    })
    .nullable(),
});
type Kept = z.infer<typeof keptSchema>;
const NOTHING_KEPT: Kept = { renewed: null, ahead: null, notTaken: null };

export interface SteamSightDeps {
  readonly api: Pick<FloatlineApi, 'steamSignIn'>;
  readonly cookies: () => Promise<SteamSignIn>;
  readonly storage: {
    readSession(key: string): Promise<unknown>;
    writeSession(key: string, value: unknown): Promise<void>;
    readLocal(key: string): Promise<unknown>;
    writeLocal(key: string, value: unknown): Promise<void>;
    removeLocal(key: string): Promise<void>;
  };
  /** Opens a page behind the seller's own; null when the browser has no window to open it in. */
  readonly openBehind: (address: string) => Promise<number | null>;
  /** Closes it, unless the seller has gone to it. */
  readonly closeBehind: (tabId: number) => Promise<void>;
  /** Steam's page that renews an ended sign-in. */
  readonly renewalPage: string;
  /** The page of Steam's sign-in that renews one that has not ended. */
  readonly aheadPage: string;
  readonly noteFailure: (failure: ApiFailure) => Promise<unknown>;
  readonly now: () => Date;
  /** From 0 up to 1, as `Math.random`. */
  readonly chance: () => number;
}

/** How long to wait once Steam has not taken one token this many times, and why not the last time. */
function waitAfter(times: number, why: NotTaken, chance: number): number {
  const steps = TRY_AGAIN_AFTER_MS[why];
  const step = steps[Math.min(times, steps.length) - 1] ?? steps[steps.length - 1] ?? 0;
  return step * (1 - GIVE_OR_TAKE + 2 * GIVE_OR_TAKE * chance);
}

/** What Floatline said of the seller, a moment ago. */
export interface Asked {
  /** This extension's own token for Floatline. */
  readonly pairing: string;
  readonly sellerSteamId: string;
  /** Null: Floatline takes no token. */
  readonly sight: SteamSight | null;
}

export function createSteamSight(deps: SteamSightDeps) {
  async function memory(): Promise<Memory> {
    const kept = memorySchema.safeParse(await deps.storage.readSession(SIGHT_KEY));
    return kept.success ? kept.data : NOTHING;
  }

  async function remember(change: Partial<Memory>): Promise<void> {
    await deps.storage.writeSession(SIGHT_KEY, { ...(await memory()), ...change });
  }

  async function kept(): Promise<Kept> {
    const read = keptSchema.safeParse(await deps.storage.readLocal(SIGHT_KEPT_KEY));
    return read.success ? read.data : NOTHING_KEPT;
  }

  async function keep(change: Partial<Kept>): Promise<void> {
    await deps.storage.writeLocal(SIGHT_KEPT_KEY, { ...(await kept()), ...change });
  }

  async function closePage(): Promise<void> {
    const { tab } = await memory();
    if (tab === null) return;
    await remember({ tab: null });
    await deps.closeBehind(tab.id);
  }

  /** Closes the page once it has had its time, whether or not Floatline can be asked now. */
  async function tidy(): Promise<void> {
    const { tab } = await memory();
    if (tab !== null && deps.now().getTime() - tab.openedAt >= RENEWAL_TAKES_MS) await closePage();
  }

  /** The connection is over: the page goes with it, and the next one begins with nothing remembered. */
  async function forget(): Promise<void> {
    await closePage();
    await deps.storage.writeSession(SIGHT_KEY, NOTHING);
    await deps.storage.removeLocal(SIGHT_KEPT_KEY);
  }

  async function openOnce(address: string, once: Partial<Kept>): Promise<void> {
    const id = await deps.openBehind(address);
    if (id === null) return;
    await keep(once);
    await remember({ tab: { id, openedAt: deps.now().getTime() } });
  }

  /** Has Steam make the next token: once for the one that ended, whatever comes of it. */
  async function renew(ended: string): Promise<void> {
    if ((await kept()).renewed !== ended) await openOnce(deps.renewalPage, { renewed: ended });
  }

  /** The same before it has ended. Whatever comes of it the old one is good until its end, which has its own try. */
  async function renewAhead(good: string): Promise<void> {
    if ((await kept()).ahead !== good) await openOnce(deps.aheadPage, { ahead: good });
  }

  async function lookOnce({ pairing, sellerSteamId, sight }: Asked): Promise<SteamSight | null> {
    const { sent, looked } = await memory();
    const { account, token } = await deps.cookies();
    const mark = token === null ? NO_TOKEN : markOf(token.secret);
    if (mark !== looked) await remember({ looked: mark });
    if (sight === null || sight.state === 'not_needed') return null;

    if (account.state === 'signed_in' && account.steamId !== sellerSteamId) {
      if (sight.state === 'other_account') return null;
      const told = await deps.api.steamSignIn(pairing, { account: 'somebody_else' });
      if (told.ok) return told.value.steam;
      await deps.noteFailure(told.failure);
      return null;
    }
    if (token === null) {
      // Closing the browser drops the cookie, and signing out does: Steam's page says which it was. Not while
      // Floatline has a good one; and once for each time it was without, which tells one from the others.
      if (sight.state !== 'read') await renew(`${NO_TOKEN} since ${sight.since}`);
      return null;
    }
    const isSellers =
      token.steamId === sellerSteamId &&
      token.audience.length === 1 &&
      token.audience[0] === COMMUNITY;
    if (!isSellers) return null;

    const now = deps.now().getTime();
    const left = token.expiresAt === null ? Infinity : token.expiresAt * 1000 - now;
    const over = left <= 0;
    if (mark === sent && sight.state === 'read') {
      if (left <= RENEW_AHEAD_MS) await renewAhead(mark);
      return null;
    }
    if (over || (mark === sent && sight.state === 'ended')) {
      await renew(mark);
      return null;
    }
    const { notTaken } = await kept();
    const waitedSince = sight.state === 'waiting' ? sight.since : null;
    // Floatline waits for one anew, as when Steam lets it in again: then at once.
    const anew = waitedSince !== null && waitedSince !== notTaken?.waitedSince;
    const before = notTaken?.mark === mark && !anew ? notTaken : null;
    if (before !== null && now < before.again) return null;

    const taken = await deps.api.steamSignIn(pairing, {
      account: 'seller',
      token: token.secret.reveal(),
    });
    if (taken.ok) {
      await remember({ sent: mark });
      if (notTaken !== null) await keep({ notTaken: null });
      await closePage();
      return taken.value.steam;
    }
    const { failure } = taken;
    if (failure.kind === 'refused' && isNotTaken(failure.code)) {
      const times = (before?.times ?? 0) + 1;
      const again = now + waitAfter(times, failure.code, deps.chance());
      await keep({ notTaken: { mark, times, again, waitedSince } });
      return null;
    }
    // Anything else says nothing of Steam: the next look sends it again.
    await deps.noteFailure(failure);
    return null;
  }

  let looking: Promise<SteamSight | null> | null = null;

  /**
   * One look at a time: one asked for meanwhile is the one under way. It answers with what Floatline said of the seller
   * once it had told it something, and else with null.
   */
  function look(asked: Asked): Promise<SteamSight | null> {
    looking ??= lookOnce(asked).finally(() => {
      looking = null;
    });
    return looking;
  }

  /** Whether this browser holds another token than at the last look; no, where none was made yet. */
  async function hasAnother(): Promise<boolean> {
    const { looked } = await memory();
    if (looked === null) return false;
    const { token } = await deps.cookies();
    return token !== null && markOf(token.secret) !== looked;
  }

  /** Whether a page of Steam's is open to renew the sign-in, and still has time to. */
  async function renewing(): Promise<boolean> {
    const { tab } = await memory();
    return tab !== null && deps.now().getTime() - tab.openedAt < RENEWAL_TAKES_MS;
  }

  return { look, hasAnother, renewing, tidy, forget };
}

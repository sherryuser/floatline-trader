/**
 * The extension follows each sale's offer and trade on Steam and sends the offer itself.
 * Background worker only.
 *
 * The seller's Steam session (access token, session id) is read from the browser for each piece of
 * work (`steam/session.ts`) and kept in this module's memory for that work only: never written to
 * any storage, never put in an answer to the popup, the site or a Steam page, never sent to
 * Floatline by this module. The access token does go there, in `steam/sight.ts` and nowhere else.
 * This module tells Floatline facts about its own sales (`steam/select.ts`) and the seller's SteamID.
 *
 * Nothing is ever sent twice for one sale: one send per sale at a time in this worker; what is
 * about to be sent is written down (`sendRecords`, which holds nothing secret) before Steam is
 * asked; and after any earlier attempt for a sale, the sent offers are looked at first, an attempt
 * whose outcome is not known blocks a new one for two minutes, the worker never sends again by
 * itself but only on the seller's press, and a sale whose offer Steam took is never sent again while
 * that offer has not ended.
 */
import { z } from 'zod';
import type { ApiFailure, FloatlineApi } from '../api/client.ts';
import { extensionSalesToFollowResponseSchema } from '../contract.ts';
import type {
  ExtensionSaleToFollow,
  ExtensionSaleToSend,
  ExtensionSalesToFollowResponse,
  ObservedOffer,
  ObservedTrade,
  OfferConfirmation,
} from '../contract.ts';
import {
  allPass,
  checkOffer,
  CS2_APP_ID,
  CS2_TRADABLE_CONTEXT,
  offerMessage,
} from '../sale/checks.ts';
import { waitsForPause as waitsForTheEnd } from '../sale/pause.ts';
import { MAY_BE_OUT, TRIED_BEFORE } from '../sale/send-answer.ts';
import { NOT_A_TRADE_LINK, steamTradeLink } from '../sale/trade-link.ts';
import type {
  ByHandEnd,
  ByHandStart,
  CancelOutcome,
  Fallback,
  FollowView,
  Problem,
  ReportOutcome,
  SendFailure,
  SendOutcome,
  SteamAccountState,
} from '../messages.ts';
import { CHANGED_KEYS } from '../messages.ts';
import { canceledNotice, confirmNotice, notSentNotice } from './notices.ts';
import type { BrowserNotice } from './notices.ts';
import type { SteamSignIn } from './steam/answers.ts';
import type { Sealed, SteamSecret } from './steam/sealed.ts';
import {
  isOpenOffer,
  offerConcerns,
  openOfferFor,
  selectObservations,
  takenOfferFor,
} from './steam/select.ts';
import { createSteamSessions } from './steam/session.ts';
import type { SteamSession } from './steam/session.ts';
import { createSteamWeb } from './steam/web.ts';
import type {
  SteamExchange,
  SteamFailure,
  SteamReads,
  SteamRequests,
  SteamResult,
} from './steam/web.ts';

/** What the trading part needs from the rest of the worker. */
export interface TradingStorage {
  readLocal(key: string): Promise<unknown>;
  writeLocal(key: string, value: unknown): Promise<void>;
  readSession(key: string): Promise<unknown>;
  writeSession(key: string, value: unknown): Promise<void>;
  notify(notice: BrowserNotice): Promise<void>;
}

/** What an addition hears of this module's work with Steam (`Addition` in `worker.ts`); no build of this repository has one. */
export interface SteamWatch {
  readonly hear: (exchange: Sealed<SteamExchange>) => void;
  /** What this module itself concluded, in its own words: never a value of Steam's. */
  readonly note: (what: string, detail: unknown) => void;
}

/** False at build time in every build without an addition, whose minifier then drops every word to the watch. */
declare const FLOATLINE_RECORDER: boolean;

/** Steam as the browser gives it. */
export interface SteamAccess {
  /** The requests; `seen` hears each with its answer, sealed. */
  readonly requests: (seen: SteamWatch['hear'] | null) => SteamRequests;
  /** What Steam's two sign-in cookies in this browser say (`readSignInCookies`). */
  readonly cookies: () => Promise<SteamSignIn>;
}

export interface TradingDeps {
  readonly api: FloatlineApi;
  readonly steam: SteamAccess;
  readonly storage: TradingStorage;
  readonly token: () => Promise<string | null>;
  /** The existing offer and cancelled reports, queued while Floatline cannot be reached. */
  readonly report: (
    report:
      | {
          kind: 'offer';
          orderId: string;
          body: {
            tradeOfferId: string;
            partnerAccountId: number;
            assetIds: string[];
            confirmation: OfferConfirmation;
          };
        }
      | { kind: 'cancelled'; orderId: string },
  ) => Promise<ReportOutcome>;
  readonly noteFailure: (failure: ApiFailure) => Promise<Problem>;
  readonly now: () => Date;
  /** Resolves this many milliseconds from now. */
  readonly wait: (ms: number) => Promise<void>;
  readonly watch: SteamWatch | null;
  /** Until when the seller paused the sending; null when they did not, or it is over. */
  readonly pausedUntil: () => Promise<string | null>;
  /** Whether the seller wants to be told of an offer to confirm. */
  readonly tellsToConfirm: () => Promise<boolean>;
}

export const TRADING_KEYS = {
  /** What was about to be sent, and what came of it, per sale. Not secret. */
  sendRecords: 'sendRecords',
  /** In session storage: whether Steam is signed in as the seller, as last found. */
  steamAccount: CHANGED_KEYS.steam,
  /** In session storage: what the last follow found per sale. */
  followView: CHANGED_KEYS.follow,
  /** In session storage: the place Steam's session was last read from, and whether it has ended. */
  sessionMemory: 'steamSessionMemory',
  /** In session storage: how far Steam's clock is ahead of this machine's, as its last answer told. */
  steamAhead: 'steamClockAhead',
  /** In session storage: whether the last look at Steam left the sent offers for the seller to read. */
  sellerMaySay: 'sellerMaySay',
  /** In session storage: when Open Steam was last pressed, until the session is found again. */
  steamOpenedAt: 'steamOpenedAt',
  /** In session storage: the sales as last answered, without the buyers' links: what to look for. */
  followed: 'followedSales',
  /** In session storage: when reports went to Floatline, and until when Floatline said to wait. */
  reports: 'observationReports',
  /** In session storage: the open offers of the sales, by id: how each was last seen, and since when so. */
  openOffers: 'openOffers',
  /** Per sale, why its offer did not go, as the seller was told: each reason once. */
  toldNotSent: 'toldNotSent',
} as const;

/**
 * Floatline takes at most 20 reports of observations in 10 minutes per token, then answers 429
 * `too_many_observations` with `Retry-After`. The worker keeps itself well under that: one report
 * per follow, a follow every three minutes, after a send or cancel and as an open offer changes, and
 * never more than this many in any 10 minutes, whatever asks; after a 429 it reports nothing until
 * Floatline's time.
 */
export const REPORT_WINDOW_MS = 10 * 60_000;
export const REPORTS_PER_WINDOW = 12;
/** However long Floatline says to wait, the worker waits at most an hour. */
export const MAX_REPORT_PAUSE_SECONDS = 3_600;
/** A follow the popup asks for when it opens is skipped if one ran this recently. */
export const POPUP_FOLLOW_GAP_MS = 60_000;
/**
 * An offer that is out is looked at between two follows, for its two next steps come one after the other as a rule: the seller
 * confirms on the phone, the buyer accepts. Every fifteen seconds for five minutes after it was made or last changed;
 * for an hour, once in each of the worker's polls; after that by the follows alone. One request to Steam, from the seller's own
 * browser, whatever number of offers is out. What it finds is told to nobody: a change has the worker follow at once, which
 * reports it as ever, and Floatline then asks Steam itself.
 */
export const LOOK_CLOSELY_EVERY_MS = 15_000;
export const LOOK_CLOSELY_FOR_MS = 5 * 60_000;
export const LOOK_BETWEEN_FOR_MS = 60 * 60_000;
const openOffersSchema = z.record(z.string(), z.object({ state: z.number(), since: z.number() }));

const reportsSchema = z.object({
  sentAt: z.array(z.number()),
  pausedUntil: z.number().nullable(),
});

const sendRecordSchema = z.object({
  orderId: z.uuid(),
  partnerAccountId: z.number().int().positive(),
  assetId: z.string(),
  startedAt: z.iso.datetime({ offset: true }),
  /** `sending` until Steam answered; one still `sending` after a restart is as `unknown`. */
  outcome: z.enum(['sending', 'sent', 'refused', 'unknown']),
  tradeOfferId: z.string().nullable(),
  /**
   * Whether no offer for the sale stood two minutes or more after it: by this worker's read or, where
   * it cannot read, by the seller's own. The newest read that can tell decides.
   */
  settled: z.boolean().optional(),
});
type SendRecord = z.infer<typeof sendRecordSchema>;
const sendRecordsSchema = z.record(z.string(), sendRecordSchema);

const problemSchema = z.object({ message: z.string(), retry: z.boolean() });
const followViewSchema = z.record(
  z.string(),
  z.object({
    step: z.enum(['send', 'confirm', 'wait_for_buyer', 'cancel_offer', 'watch']),
    offerState: z.number().nullable(),
    tradeStatus: z.number().nullable(),
    problem: problemSchema.nullable(),
    fallback: z.enum(['trade_offer_page', 'sent_offers']).nullable(),
    reference: z.string().default(''),
    leftover: z.array(z.string()).default([]),
    leftoverAsking: z.array(z.string()).default([]),
    canceledItem: z.string().nullable().default(null),
  }),
);
const steamAccountSchema = z.enum([
  'not_checked',
  'found',
  'signed_out',
  'other_account',
  'ended',
  'unreadable',
  'unavailable',
]);

const toldNotSentSchema = z.record(z.string(), z.array(z.string()));

/** Why nothing went that is no news: one is going or went already, the seller paused it, or Floatline waits for none. */
const NOT_TOLD: ReadonlySet<SendFailure> = new Set([
  'busy',
  'paused',
  'already_sent',
  'not_to_send',
  'not_paired',
]);

/** The worker's own work came to nothing here, and a press is what the offer waits for; or a press was first. */
const LEFT_TO_A_PRESS: ReadonlySet<SendFailure> = new Set(['needs_click', 'busy', 'paused']);
/** How long a press waits for the worker's own work: Steam may never answer it, and until then nothing else goes for that sale. */
const PRESS_WAITS_MS = 20_000;

const sessionMemorySchema = z.object({
  source: z.string().nullable(),
  ended: z.string().nullable(),
});

/** The steps at which a sale's offer is to go or is out: only these keep one and tidy. */
const TIDY_STEPS: ReadonlySet<string> = new Set(['send', 'confirm', 'wait_for_buyer']);
/** Without Steam's clock, the look for an offer made since an attempt reaches this far back. */
const CLOCK_MARGIN_WITHOUT_STEAM_MS = 3_600_000;
/** An offer sent this close to its deadline could not be reported to Floatline in time. */
const REPORT_MARGIN_MS = 5_000;
/** After an attempt whose outcome is not known, no new one for this long. */
export const UNKNOWN_SEND_PAUSE_MS = 2 * 60_000;
/** Records older than this are dropped: a sale is long decided by then. */
const RECORD_LIFETIME_MS = 30 * 24 * 3_600_000;
/**
 * Offer states in which an offer can no longer become a trade, whoever ended it: invalid (1), countered
 * (4: the buyer's own offer took its place), expired, cancelled, declined, its items gone, cancelled by
 * the second factor.
 */
const ENDED_WITHOUT_TRADE: ReadonlySet<number> = new Set([1, 4, 5, 6, 7, 8, 10]);
/** Open Steam has had its chance once its page was open this long: Steam renews on the way to it. */
export const OPEN_STEAM_TAKES_MS = 30_000;
/** Floatline takes up to this many offers and trades in one report. */
const REPORT_CHUNK = 100;
/** The trade history is read back to the oldest followed sale, with this much to spare. */
const HISTORY_MARGIN_MS = 3_600_000;
/** A SteamID64 of an individual account is this plus its account id. */
const STEAM_INDIVIDUAL_BASE = 76_561_197_960_265_728n;

type SteamNotReady = Exclude<SteamAccountState, 'found' | 'not_checked'>;

/** Why Steam could not be asked as the seller, before what that means for the send or cancel. */
const STEAM_NOT_READY: Readonly<Record<SteamNotReady, string>> = {
  signed_out: 'Steam is not signed in in this browser.',
  other_account: 'Steam is signed in to another account in this browser.',
  ended: 'Your Steam session ended.',
  unreadable: 'Cannot read your Steam session.',
  unavailable: 'Steam did not answer.',
};

/** Where pressing again by itself does not help. */
function mayRetry(account: SteamNotReady): boolean {
  return account !== 'other_account';
}

const BEING_SENT: Problem = { message: 'This offer is being sent right now.', retry: false };
/** Said while the worker is at a sale's offer, which it may be sending or only looking at. */
export const AT_WORK: Problem = {
  message: 'The extension is at this offer now. One moment.',
  retry: false,
};
const NONE_WAS_MADE = 'The last try made no offer. Try again.';
const LAST_ONE_ENDED = 'The last offer ended. Send again.';

function steamIdOf(accountId: number): string {
  return String(STEAM_INDIVIDUAL_BASE + BigInt(accountId));
}

function confirmationOfOffer(offer: ObservedOffer): OfferConfirmation {
  if (offer.state !== 9) return 'none';
  return offer.confirmationMethod === 1 ? 'email' : 'mobile';
}

/** An offer that is exactly the sale's: to the buyer, the copy from context 2 alone, nothing asked. */
function isExactOffer(offer: ObservedOffer, sale: ExtensionSaleToFollow): boolean {
  const ids = new Set([sale.copy.assetId, sale.copy.listedAssetId]);
  const [given, ...more] = offer.itemsToGive;
  if (given === undefined) return false;
  return (
    offer.partnerAccountId === sale.buyer.partnerAccountId &&
    more.length === 0 &&
    given.appId === String(CS2_APP_ID) &&
    given.contextId === CS2_TRADABLE_CONTEXT &&
    ids.has(given.assetId) &&
    offer.itemsToReceive.length === 0
  );
}

function isUnreachable(result: SteamResult<unknown>): boolean {
  return !result.ok && result.failure.kind === 'unreachable';
}

function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < list.length; start += size) out.push(list.slice(start, start + size));
  return out;
}

/** The seller's sent offers as Steam listed them, and this machine's time when the read began. */
interface OffersRead extends SteamReads<ObservedOffer> {
  readonly readAt: number;
}

type SessionCheck =
  | {
      readonly ok: true;
      readonly session: SteamSession;
      /** The seller's sent offers, which every piece of work starts from. */
      readonly offers: OffersRead;
    }
  | {
      readonly ok: false;
      readonly account: SteamNotReady;
      /**
       * Steam was looked at, and nothing the seller can mend in this browser stops the offers from
       * being read: only their own eyes can. False, too, when Steam gave no answer at all.
       */
      readonly sellerMaySay: boolean;
    };

export function createTrading(deps: TradingDeps) {
  const { api, storage } = deps;
  const { watch } = deps;
  const steam = createSteamWeb(deps.steam.requests(watch?.hear ?? null));
  const sessions = createSteamSessions({
    places: { signInPage: (path) => steam.signInPage(path), cookies: deps.steam.cookies },
    memory: {
      read: async () => {
        const kept = sessionMemorySchema.safeParse(
          await storage.readSession(TRADING_KEYS.sessionMemory),
        );
        return kept.success ? kept.data : { source: null, ended: null };
      },
      write: (memory) => storage.writeSession(TRADING_KEYS.sessionMemory, memory),
    },
  });

  /** Whether the seller has paused the sending, and this sale can wait for its end (`sale/pause.ts`). */
  async function waitsForPause(sendBy: string | null): Promise<boolean> {
    const now = deps.now();
    // Until Steam has answered once, this machine's own clock.
    const ahead = z.number().safeParse(await storage.readSession(TRADING_KEYS.steamAhead));
    const trueTime = new Date(now.getTime() + (ahead.success ? ahead.data : 0));
    return waitsForTheEnd(await deps.pausedUntil(), sendBy, now, trueTime);
  }

  async function setAccount(state: SteamAccountState): Promise<void> {
    await storage.writeSession(TRADING_KEYS.steamAccount, state);
  }

  /**
   * Steam's session for one piece of work, only when it is the seller's account, with the sent
   * offers. Their read is what shows whether Steam takes the token: one it refuses is looked for
   * afresh, once. The values stay in the caller's hands for that work alone.
   */
  async function steamSession(expectedSteamId: string): Promise<SessionCheck> {
    const lookedAt = deps.now().getTime();
    const not = async (account: SteamNotReady, looked = true): Promise<SessionCheck> => {
      if (FLOATLINE_RECORDER) watch?.note('session', { state: account });
      await setAccount(account);
      const sellerMaySay = looked && (await beyondMending(account, lookedAt));
      await storage.writeSession(TRADING_KEYS.sellerMaySay, sellerMaySay);
      return { ok: false, account, sellerMaySay };
    };
    let refused: SteamSecret | null = null;
    for (let round = 0; round < 2; round += 1) {
      const found = await sessions.look(refused);
      if (found.state === 'unreadable' && (found.steamId ?? expectedSteamId) !== expectedSteamId) {
        return not('other_account');
      }
      if (found.state === 'unavailable') return not('unavailable', false);
      if (found.state !== 'signed_in') return not(found.state);
      const { session } = found;
      if (session.steamId !== expectedSteamId) return not('other_account');
      const readAt = deps.now().getTime();
      const offers = await steam.sentOffers(session);
      if (offers.ok) {
        if (FLOATLINE_RECORDER) {
          watch?.note('session', { state: 'found', source: found.source });
        }
        await sessions.taken();
        await setAccount('found');
        await storage.writeSession(TRADING_KEYS.sellerMaySay, false);
        await storage.writeSession(TRADING_KEYS.steamOpenedAt, null);
        const { serverTime } = offers.value;
        if (serverTime !== null) {
          await storage.writeSession(TRADING_KEYS.steamAhead, serverTime - readAt);
        }
        return { ok: true, session, offers: { ...offers.value, readAt } };
      }
      if (offers.failure.kind !== 'session_ended') {
        // No answer here is a dead network, unless Steam's own pages do answer.
        const there =
          offers.failure.kind !== 'unreachable' || !isUnreachable(await steam.signInPage('/'));
        return not('unavailable', there);
      }
      if (FLOATLINE_RECORDER) watch?.note('token refused', { source: found.source });
      refused = session.accessToken;
    }
    // Steam refused the newest token there is, too.
    return not('ended');
  }

  /** Whether nothing the seller does in this browser brings the offers back to this extension. */
  async function beyondMending(account: SteamNotReady, lookedAt: number): Promise<boolean> {
    switch (account) {
      case 'signed_out':
      case 'other_account':
        return false;
      case 'unreadable':
      case 'unavailable':
        return true;
      case 'ended': {
        // Steam's own page renews an ended session: only once that was tried, and did not.
        const openedAt = await storage.readSession(TRADING_KEYS.steamOpenedAt);
        return typeof openedAt === 'number' && lookedAt - openedAt >= OPEN_STEAM_TAKES_MS;
      }
    }
  }

  /** Open Steam was pressed. */
  function steamOpened(): Promise<void> {
    return storage.writeSession(TRADING_KEYS.steamOpenedAt, deps.now().getTime());
  }

  /** What a read that failed after the session was found says of the account, kept and answered. */
  async function accountAfterFailure(
    failure: SteamFailure,
    refused: 'signed_out' | 'ended',
  ): Promise<SteamNotReady> {
    const account =
      failure.kind === 'sent_away'
        ? 'ended'
        : failure.kind === 'session_ended'
          ? refused
          : 'unavailable';
    await setAccount(account);
    return account;
  }

  async function records(): Promise<Record<string, SendRecord>> {
    const parsed = sendRecordsSchema.safeParse(await storage.readLocal(TRADING_KEYS.sendRecords));
    return parsed.success ? parsed.data : {};
  }

  /** Every change to the records goes through this one chain: two sales never lose one. */
  let recordWrites: Promise<void> = Promise.resolve();

  function changeRecords(
    change: (current: Readonly<Record<string, SendRecord>>) => SendRecord | null,
  ): Promise<void> {
    const write = recordWrites.then(async () => {
      const now = deps.now().getTime();
      const current = await records();
      const record = change(current);
      if (record === null) return;
      const kept = Object.fromEntries(
        Object.entries(current).filter(
          ([orderId, item]) =>
            orderId !== record.orderId &&
            now - new Date(item.startedAt).getTime() < RECORD_LIFETIME_MS,
        ),
      );
      await storage.writeLocal(TRADING_KEYS.sendRecords, { ...kept, [record.orderId]: record });
    });
    // A failed write fails its own caller; the chain goes on for the next one.
    recordWrites = write.catch(() => undefined);
    return write;
  }

  function writeRecord(record: SendRecord): Promise<void> {
    return changeRecords(() => record);
  }

  /** Adds to what is written of an attempt, unless a newer one has taken its place meanwhile. */
  function amendRecord(
    attempt: SendRecord,
    change: Partial<Pick<SendRecord, 'outcome' | 'tradeOfferId' | 'settled'>>,
  ): Promise<void> {
    return changeRecords((current) => {
      const now = current[attempt.orderId];
      return now?.startedAt === attempt.startedAt ? { ...now, ...change } : null;
    });
  }

  async function views(): Promise<Record<string, FollowView>> {
    const parsed = followViewSchema.safeParse(await storage.readSession(TRADING_KEYS.followView));
    return parsed.success ? parsed.data : {};
  }

  /** What the popup shows of a sale, with this much of it changed. */
  async function noteView(
    sale: Pick<ExtensionSaleToFollow, 'orderId' | 'step' | 'reference'>,
    change: Partial<Pick<FollowView, 'problem' | 'fallback' | 'canceledItem'>>,
  ): Promise<void> {
    const current = await views();
    const before: FollowView = current[sale.orderId] ?? {
      step: sale.step,
      offerState: null,
      tradeStatus: null,
      problem: null,
      fallback: null,
      reference: sale.reference,
      leftover: [],
      leftoverAsking: [],
      canceledItem: null,
    };
    await storage.writeSession(TRADING_KEYS.followView, {
      ...current,
      [sale.orderId]: { ...before, reference: sale.reference, ...change },
    });
  }

  function noteProblem(
    sale: Pick<ExtensionSaleToFollow, 'orderId' | 'step' | 'reference'>,
    problem: Problem | null,
    fallback: Fallback,
  ): Promise<void> {
    return noteView(sale, { problem, fallback });
  }

  async function toFollow(): Promise<
    | { ok: true; token: string; list: ExtensionSalesToFollowResponse }
    | { ok: false; problem: Problem | null; unreachable: boolean }
  > {
    const held = await deps.token();
    if (held === null) return { ok: false, problem: null, unreachable: false };
    const answer = await api.salesToFollow(held);
    if (!answer.ok) {
      const unreachable = answer.failure.kind === 'unreachable';
      return { ok: false, problem: await deps.noteFailure(answer.failure), unreachable };
    }
    await storage.writeSession(TRADING_KEYS.followed, {
      ...answer.value,
      sales: answer.value.sales.map((sale) => ({ ...sale, buyerTradeUrl: null })),
    });
    return { ok: true, token: held, list: answer.value };
  }

  /**
   * The sales to look for among the sent offers: Floatline's word, or while it cannot be reached, its
   * last one. Enough to look by; nothing is ever sent on it.
   */
  async function toLookFor(): Promise<ExtensionSalesToFollowResponse | null> {
    const listed = await toFollow();
    if (listed.ok) return listed.list;
    if (!listed.unreachable) return null;
    const kept = extensionSalesToFollowResponseSchema.safeParse(
      await storage.readSession(TRADING_KEYS.followed),
    );
    return kept.success ? kept.data : null;
  }

  // More than one offer for a sale.

  /**
   * Of the open offers that give exactly the sale's copy to its buyer and ask nothing, the one to
   * keep (the one the sale names, else the one Steam answered the send with, else the oldest) and
   * the rest. An offer with anything more, or asking for something, is the seller's own: never
   * among them.
   */
  function exactOpenOffers(
    sale: ExtensionSaleToFollow,
    offers: readonly ObservedOffer[],
    preferred: string | null,
    others: readonly ExtensionSaleToFollow[],
  ): { keep: ObservedOffer | null; extra: readonly ObservedOffer[] } {
    // An offer that also concerns another followed sale (the same copy to the same buyer, sold
    // again) is never this sale's to keep or to cancel: only the leftover rule decides it.
    const exact = offers.filter(
      (offer) =>
        isOpenOffer(offer) &&
        isExactOffer(offer, sale) &&
        !others.some((other) => offerConcerns(offer, other)),
    );
    const oldest = [...exact].sort(
      (a, b) =>
        a.timeCreated - b.timeCreated ||
        a.tradeOfferId.length - b.tradeOfferId.length ||
        a.tradeOfferId.localeCompare(b.tradeOfferId),
    )[0];
    const keep =
      exact.find((offer) => offer.tradeOfferId === sale.offer?.tradeOfferId) ??
      exact.find((offer) => offer.tradeOfferId === preferred) ??
      oldest ??
      null;
    return { keep, extra: exact.filter((offer) => offer !== keep) };
  }

  /**
   * Cancels every exact open offer for the sale but the one kept: two can exist when a lost
   * answer's POST was repeated by the browser, Steam listed an offer late, or the seller made one by
   * hand too. No click is needed, and nobody is told: the one kept is the same offer. Returns it.
   */
  async function tidyDuplicates(
    session: SteamSession,
    sale: ExtensionSaleToFollow,
    offers: readonly ObservedOffer[],
    preferred: string | null,
    all: readonly ExtensionSaleToFollow[],
  ): Promise<{ keep: ObservedOffer | null; cancelled: ReadonlySet<string> }> {
    const cancelled = new Set<string>();
    // Only a sale whose offer is to go or is out keeps one; a sale at `watch` or `cancel_offer`
    // never keeps an offer and never tidies.
    if (!TIDY_STEPS.has(sale.step)) return { keep: null, cancelled };
    const others = all.filter((other) => other.orderId !== sale.orderId);
    const { keep, extra } = exactOpenOffers(sale, offers, preferred, others);
    for (const offer of extra) {
      const answer = await steam.cancelOffer(session, offer.tradeOfferId);
      if (answer.ok) cancelled.add(offer.tradeOfferId);
    }
    return { keep, cancelled };
  }

  /** The offer ids the followed sales other than this one name. */
  function namedByOthers(
    sale: ExtensionSaleToFollow,
    all: readonly ExtensionSaleToFollow[],
  ): ReadonlySet<string> {
    return new Set(
      all.flatMap((other) =>
        other.orderId === sale.orderId || other.offer === null ? [] : [other.offer.tradeOfferId],
      ),
    );
  }

  /**
   * The open offers a sale at `watch` left behind: to its buyer, giving its copy, named by no
   * other followed sale. The popup offers to cancel them, and the worker cancels them by itself.
   */
  function leftoversOf(
    sale: ExtensionSaleToFollow,
    offers: readonly ObservedOffer[],
    all: readonly ExtensionSaleToFollow[],
  ): ObservedOffer[] {
    // Only an order that has ended leaves offers behind: a live sale at `watch` never has any.
    if (!sale.orderEnded || sale.step === 'cancel_offer') return [];
    const named = namedByOthers(sale, all);
    return offers.filter(
      (offer) => isOpenOffer(offer) && offerConcerns(offer, sale) && !named.has(offer.tradeOfferId),
    );
  }

  /** A leftover the buyer could take for nothing: what the worker may cancel by itself. */
  function asksNothingBack(offer: ObservedOffer): boolean {
    return offer.itemsToReceive.length === 0;
  }

  // Following.

  let following: Promise<void> | null = null;
  let followAgain = false;

  async function followOnce(): Promise<void> {
    const listed = await toFollow();
    if (!listed.ok) return;
    const { token, list } = listed;
    if (list.sales.length === 0) {
      // With no sale to follow, Steam is asked nothing at all.
      await storage.writeSession(TRADING_KEYS.followView, {});
      await forgetOpenOffers();
      await setAccount('not_checked');
      return;
    }
    const checked = await steamSession(list.steamId);
    if (!checked.ok) {
      for (const sale of list.sales) {
        if (sale.step !== 'send' || (await waitsForPause(sale.sendBy))) continue;
        await tellNotSent(sale, await steamNotSent(sale.orderId, checked), list.sales);
      }
      return;
    }
    const { session, offers } = checked;
    const tried = await records();
    for (const sale of list.sales) {
      const attempt = tried[sale.orderId];
      if (attempt !== undefined) await noteRead(attempt, sale, offers);
    }
    const oldest = Math.min(...list.sales.map((sale) => new Date(sale.placedAt).getTime()));
    const history = await steam.tradeHistory(session, new Date(oldest - HISTORY_MARGIN_MS));
    // Without it the offers are reported all the same, and before anything is sent: a sale to send
    // needs nothing of past trades, and what became of an offer made elsewhere Floatline hears first.
    if (!history.ok) await accountAfterFailure(history.failure, 'ended');
    const trades = history.ok ? history.value.entries : [];
    const sent = await records();
    // What is true now: an offer this follow cancelled is out of the list the next sale sees.
    let current: readonly ObservedOffer[] = offers.entries;
    for (const sale of list.sales) {
      const record = sent[sale.orderId];
      const { cancelled } = await tidyDuplicates(
        session,
        sale,
        current,
        record?.outcome === 'sent' ? record.tradeOfferId : null,
        list.sales,
      );
      current = current.filter((offer) => !cancelled.has(offer.tradeOfferId));
    }
    const chosen = selectObservations(list.sales, offers.entries, trades);
    const offerChunks = chunks(chosen.offers, REPORT_CHUNK);
    const tradeChunks = chunks(chosen.trades, REPORT_CHUNK);
    for (let index = 0; index < Math.max(offerChunks.length, tradeChunks.length); index += 1) {
      if (!(await mayReport())) break;
      const answer = await api.reportObservations(token, {
        steamId: list.steamId,
        offers: offerChunks[index] ?? [],
        trades: tradeChunks[index] ?? [],
      });
      await noteReport(answer.ok ? null : answer.failure);
      if (!answer.ok) {
        if (answer.failure.kind === 'refused' && answer.failure.code === 'steam_account_mismatch') {
          await setAccount('other_account');
        } else if (!(answer.failure.kind === 'refused' && answer.failure.status === 429)) {
          await deps.noteFailure(answer.failure);
        }
        break;
      }
    }
    // Read now, not when the follow began: a send may have ended meanwhile.
    const [before, attempts] = [await views(), await records()];
    const next: Record<string, FollowView> = {};
    for (const sale of list.sales) {
      const offer =
        chosen.offers.find((item) => item.tradeOfferId === sale.offer?.tradeOfferId) ??
        chosen.offers.find((item) => offerConcerns(item, sale)) ??
        null;
      const trade = latestTrade(sale, chosen.trades);
      const earlier = before[sale.orderId];
      // A problem stays only while the sale still waits on the same step.
      const kept =
        earlier?.step === sale.step
          ? { problem: earlier.problem, fallback: earlier.fallback }
          : { problem: null, fallback: null };
      next[sale.orderId] = {
        step: sale.step,
        offerState: offer?.state ?? null,
        // As it was last seen while the history does not answer.
        tradeStatus: history.ok ? (trade?.status ?? null) : (earlier?.tradeStatus ?? null),
        ...afterLastTry(sale, attempts[sale.orderId], offers, kept),
        reference: sale.reference,
        leftover: leftoversOf(sale, current, list.sales).map((offer) => offer.tradeOfferId),
        leftoverAsking: leftoversOf(sale, current, list.sales)
          .filter((offer) => !asksNothingBack(offer))
          .map((offer) => offer.tradeOfferId),
        canceledItem: earlier?.canceledItem ?? null,
      };
    }
    await storage.writeSession(TRADING_KEYS.followView, next);
    await noteOpenOffers(list.sales, current);
    await sendAndCancel(list.sales, current);
  }

  // Between two follows.

  async function openOffers(): Promise<z.infer<typeof openOffersSchema>> {
    const kept = openOffersSchema.safeParse(await storage.readSession(TRADING_KEYS.openOffers));
    return kept.success ? kept.data : {};
  }

  /** The offers a follow found out for the sales whose offer is to go or is out: what is looked at before the next. */
  async function noteOpenOffers(
    sales: readonly ExtensionSaleToFollow[],
    offers: readonly ObservedOffer[],
  ): Promise<void> {
    const before = await openOffers();
    const now = deps.now().getTime();
    const out = offers.filter(
      (offer) =>
        isOpenOffer(offer) &&
        sales.some((sale) => TIDY_STEPS.has(sale.step) && offerConcerns(offer, sale)),
    );
    await storage.writeSession(
      TRADING_KEYS.openOffers,
      Object.fromEntries(
        out.map(({ tradeOfferId, state }) => {
          const seen = before[tradeOfferId];
          return [tradeOfferId, { state, since: seen?.state === state ? seen.since : now }];
        }),
      ),
    );
  }

  /** Another connection: what was out for the seller of the last one is not this one's. */
  function forgetOpenOffers(): Promise<void> {
    return storage.writeSession(TRADING_KEYS.openOffers, {});
  }

  /** One look at them. False where Steam could not be asked as the seller, which the next follow says. */
  async function lookAtOpenOffers(): Promise<boolean> {
    const kept = extensionSalesToFollowResponseSchema.safeParse(
      await storage.readSession(TRADING_KEYS.followed),
    );
    if (!kept.success || (await deps.token()) === null) return false;
    const checked = await steamSession(kept.data.steamId);
    if (!checked.ok) return false;
    const states = new Map(
      checked.offers.entries.map(({ tradeOfferId, state }) => [tradeOfferId, state]),
    );
    const known = Object.entries(await openOffers());
    if (known.some(([offerId, { state }]) => states.get(offerId) !== state)) await follow();
    return true;
  }

  async function lookBetween(justRead: boolean): Promise<void> {
    for (let read = justRead; ; read = false) {
      const newest = Math.max(...Object.values(await openOffers()).map(({ since }) => since));
      const quietFor = deps.now().getTime() - newest;
      if (quietFor >= LOOK_BETWEEN_FOR_MS) return;
      if (!read && !(await lookAtOpenOffers())) return;
      if (quietFor >= LOOK_CLOSELY_FOR_MS) return;
      await deps.wait(LOOK_CLOSELY_EVERY_MS);
    }
  }

  let looking: Promise<void> | null = null;

  /**
   * Looks at the open offers for as long as they are to be looked at, one such round at a time. `justRead`: a follow has
   * just read them. A worker the browser stops in the middle goes on at its next poll.
   */
  function watchOffers({ justRead }: { readonly justRead: boolean }): Promise<void> {
    looking ??= lookBetween(justRead).finally(() => {
      looking = null;
    });
    return looking;
  }

  /**
   * What the worker does by itself once it has looked: sends each offer that waits, unless the seller has
   * paused that, and cancels those a sale says to cancel. The seller confirms each offer in the Steam app.
   */
  async function sendAndCancel(
    sales: readonly ExtensionSaleToFollow[],
    offers: readonly ObservedOffer[],
  ): Promise<void> {
    for (const sale of sales) {
      if (sale.step === 'send') {
        if (await waitsForPause(sale.sendBy)) continue;
        const outcome = await sendByItself(sale.orderId);
        if (outcome.state === 'sent') followAgain = true;
        else await tellNotSent(sale, outcome, sales);
      } else if (sale.step === 'cancel_offer') {
        const outcome = await cancelLocked(sale.orderId, 'automatic');
        if (outcome.state === 'cancelled') followAgain = true;
      } else if (leftoversOf(sale, offers, sales).some((offer) => asksNothingBack(offer))) {
        // Only leftovers that give the copy for nothing: one asking for items back is the
        // seller's own trade with that person, and only the seller's click cancels it.
        const outcome = await cancelLocked(sale.orderId, 'automatic');
        if (outcome.state === 'cancelled' || outcome.state === 'cleared') followAgain = true;
      }
    }
  }

  /**
   * An offer that did not go has no press to answer, and the sale ends in twelve hours: the browser
   * says why, each reason once a sale. That it waits for a press is news only where no reason was told.
   */
  async function tellNotSent(
    sale: ExtensionSaleToFollow,
    outcome: SendOutcome,
    sales: readonly ExtensionSaleToFollow[],
  ): Promise<void> {
    if (outcome.state === 'sent' || NOT_TOLD.has(outcome.reason)) return;
    const { orderId, reference } = sale;
    const stored = toldNotSentSchema.safeParse(await storage.readLocal(TRADING_KEYS.toldNotSent));
    const told = stored.success ? stored.data : {};
    const before = told[orderId] ?? [];
    const waits = outcome.reason === 'needs_click';
    if (waits && !(await triedBefore()).includes(orderId)) return;
    if (waits ? before.length > 0 : before.includes(outcome.reason)) return;
    const followed = new Set(sales.map((other) => other.orderId));
    await storage.writeLocal(TRADING_KEYS.toldNotSent, {
      ...Object.fromEntries(Object.entries(told).filter(([id]) => followed.has(id))),
      [orderId]: [...before, outcome.reason],
    });
    const why = waits ? ((await views())[orderId]?.problem ?? outcome.problem) : outcome.problem;
    await storage.notify(notSentNotice(reference, why.message));
  }

  /**
   * What the popup says of a sale still to send whose last try has no known end, once the sent offers
   * are read: that one may be out, or, when none is there, that the way by hand is open again. Without
   * the second a seller whom Steam keeps refusing for a reason of its own would be led to look at
   * offers that are not there for as long as the sale lasts.
   */
  function afterLastTry(
    sale: ExtensionSaleToFollow,
    attempt: SendRecord | undefined,
    offers: OffersRead,
    kept: Pick<FollowView, 'problem' | 'fallback'>,
  ): Pick<FollowView, 'problem' | 'fallback'> {
    if (sale.step !== 'send' || attempt === undefined || sending.has(sale.orderId)) return kept;
    if (attempt.outcome === 'sent' || attempt.outcome === 'refused') return kept;
    if (stillInTheWay(attempt, sale, offers) === null) {
      const message = madeSince(attempt, sale, offers).length > 0 ? LAST_ONE_ENDED : NONE_WAS_MADE;
      return { problem: { message, retry: true }, fallback: 'trade_offer_page' };
    }
    return kept.fallback === 'sent_offers'
      ? kept
      : { problem: { message: MAY_BE_OUT, retry: false }, fallback: 'sent_offers' };
  }

  async function reports(): Promise<z.infer<typeof reportsSchema>> {
    const parsed = reportsSchema.safeParse(await storage.readSession(TRADING_KEYS.reports));
    const now = deps.now().getTime();
    const current = parsed.success ? parsed.data : { sentAt: [], pausedUntil: null };
    return {
      sentAt: current.sentAt.filter((at) => now - at < REPORT_WINDOW_MS),
      pausedUntil:
        current.pausedUntil !== null && current.pausedUntil > now ? current.pausedUntil : null,
    };
  }

  /** Whether a report may go now: Floatline did not say to wait, and the budget is not spent. */
  async function mayReport(): Promise<boolean> {
    const current = await reports();
    return current.pausedUntil === null && current.sentAt.length < REPORTS_PER_WINDOW;
  }

  /** Counts a report sent; after a 429, waits as long as Floatline said (ten minutes if not). */
  async function noteReport(failure: ApiFailure | null): Promise<void> {
    const current = await reports();
    const now = deps.now().getTime();
    const limited = failure?.kind === 'refused' && failure.status === 429;
    const waitSeconds = Math.min(
      MAX_REPORT_PAUSE_SECONDS,
      failure?.kind === 'refused' && failure.retryAfterSeconds !== null
        ? failure.retryAfterSeconds
        : REPORT_WINDOW_MS / 1000,
    );
    await storage.writeSession(TRADING_KEYS.reports, {
      sentAt: [...current.sentAt, now],
      pausedUntil: limited ? now + waitSeconds * 1000 : current.pausedUntil,
    });
  }

  /** The newest trade with the sale's buyer giving its copy, or the trade that undid it. */
  function latestTrade(
    sale: ExtensionSaleToFollow,
    trades: readonly ObservedTrade[],
  ): ObservedTrade | null {
    const ids = new Set([sale.copy.assetId, sale.copy.listedAssetId]);
    const own = trades.filter(
      (trade) =>
        trade.partnerSteamId === sale.buyer.steamId &&
        trade.given.some((asset) => asset.appId === String(CS2_APP_ID) && ids.has(asset.assetId)),
    );
    return own.sort((a, b) => b.timeInit - a.timeInit)[0] ?? null;
  }

  /** Read through a function: a send or cancel during the follow sets it meanwhile. */
  function askedAgain(): boolean {
    return followAgain;
  }

  let lastFollowStarted = 0;

  /** What the popup asks when it opens: a follow, unless one ran within the last minute. */
  function followForPopup(): Promise<void> {
    if (following !== null) return following;
    if (deps.now().getTime() - lastFollowStarted < POPUP_FOLLOW_GAP_MS) return Promise.resolve();
    return follow();
  }

  /** Follows now; a follow asked for while one runs makes that one run once more. */
  function follow(): Promise<void> {
    lastFollowStarted = deps.now().getTime();
    if (following !== null) {
      followAgain = true;
      return following;
    }
    const run = (async () => {
      try {
        let rounds = 0;
        do {
          followAgain = false;
          await followOnce();
          rounds += 1;
        } while (askedAgain() && rounds < 3);
      } finally {
        following = null;
      }
      void watchOffers({ justRead: true });
    })();
    following = run;
    return run;
  }

  // Sending.

  const sending = new Set<string>();
  /** Of those, what the worker does by itself, with what will come of it: a press waits for that. */
  const byItself = new Map<string, Promise<SendOutcome>>();

  function notSent(reason: SendFailure, problem: Problem, fallback: Fallback = null): SendOutcome {
    return { state: 'not_sent', reason, problem, fallback };
  }

  /** With the sent offers unread: whether an attempt for the sale may have an offer out. */
  function holdsUnread(attempt: SendRecord | undefined): boolean {
    return attempt !== undefined && attempt.outcome !== 'refused' && attempt.settled !== true;
  }

  async function mayBeOut(orderId: string): Promise<boolean> {
    return holdsUnread((await records())[orderId]);
  }

  /**
   * Writes on an attempt what a read of the sent offers says of it, so that a session lost later does
   * not take it back. A read that cannot tell yet leaves what was written.
   */
  async function noteRead(
    attempt: SendRecord,
    sale: ExtensionSaleToFollow,
    offers: OffersRead,
  ): Promise<void> {
    const settled = stillInTheWay(attempt, sale, offers) === null;
    if (settled !== (attempt.settled === true)) await amendRecord(attempt, { settled });
  }

  /**
   * Whether the seller's word can settle a try: its end is not known, Steam has had its two minutes, and
   * nothing has settled it yet.
   */
  function isTheirsToSettle(attempt: SendRecord): boolean {
    if (attempt.outcome === 'sent' || !holdsUnread(attempt)) return false;
    return deps.now().getTime() - new Date(attempt.startedAt).getTime() >= UNKNOWN_SEND_PAUSE_MS;
  }

  /**
   * The sales whose earlier try left them without an offer, by order id: the worker sends none of them
   * again by itself. As the tries are written down, a restart forgets none. Not one whose offer Steam
   * took and that has not ended: it is out, or the buyer has taken it, whatever Floatline knows yet.
   */
  async function triedBefore(): Promise<string[]> {
    return Object.values(await records())
      .filter(
        ({ orderId, outcome, settled }) =>
          !sending.has(orderId) && (outcome !== 'sent' || settled === true),
      )
      .map(({ orderId }) => orderId);
  }

  /** Of those, the ones whose try may have made an offer all the same: its end is not known, and nothing has settled it. */
  async function maybeOut(): Promise<string[]> {
    return Object.values(await records())
      .filter(
        (attempt) =>
          !sending.has(attempt.orderId) && attempt.outcome !== 'sent' && holdsUnread(attempt),
      )
      .map(({ orderId }) => orderId);
  }

  /** The sales whose offer this browser made, after its own checks of the buyer and of the trade: by order id. */
  async function sentHere(): Promise<string[]> {
    return Object.values(await records())
      .filter(({ outcome }) => outcome === 'sent')
      .map(({ orderId }) => orderId);
  }

  /** The sales the popup asks the seller about, by order id, when the last look could not read. */
  async function toAskSeller(): Promise<string[]> {
    if ((await storage.readSession(TRADING_KEYS.sellerMaySay)) !== true) return [];
    return Object.values(await records())
      .filter((attempt) => !sending.has(attempt.orderId) && isTheirsToSettle(attempt))
      .map((attempt) => attempt.orderId);
  }

  /**
   * The seller looked at their sent offers and saw none for the sale. Taken only on one more look of this
   * worker's own that could not read them either: what it can read decides, and without a look there
   * is nothing to say it could not.
   */
  async function takeSellersWord(orderId: string): Promise<void> {
    await ownWork(orderId);
    if (sending.has(orderId)) return;
    sending.add(orderId);
    try {
      const attempt = (await records())[orderId];
      if (attempt === undefined || !isTheirsToSettle(attempt)) return;
      const look = await lookForOffers(attempt);
      if (look.state !== 'unread' || !look.sellerMaySay) return;
      await amendRecord(attempt, { settled: true });
      const reference = (await views())[orderId]?.reference ?? '';
      await noteProblem({ orderId, step: 'send', reference }, null, null);
    } finally {
      sending.delete(orderId);
    }
  }

  /** Steam could not be asked as the seller, so the sent offers are unread. */
  async function steamNotSent(
    orderId: string,
    { account, sellerMaySay }: Extract<SessionCheck, { ok: false }>,
  ): Promise<SendOutcome> {
    const reason: SendFailure = `steam_${account}`;
    const why = STEAM_NOT_READY[account];
    if (await mayBeOut(orderId)) {
      // Never Steam's page for a new offer: the seller would make a second one by hand.
      return notSent(
        reason,
        { message: `${why} ${MAY_BE_OUT}`, retry: mayRetry(account) },
        'sent_offers',
      );
    }
    return notSent(
      reason,
      { message: `${why} Nothing was sent.`, retry: mayRetry(account) },
      sellerMaySay || account === 'unavailable' ? 'trade_offer_page' : null,
    );
  }

  /** Whether something is being done about this sale's offer now. */
  function isAtWork(orderId: string): boolean {
    return sending.has(orderId);
  }

  /**
   * Why the seller may not make this sale's offer by hand on Steam's page, or null: a press is
   * sending it, or an earlier attempt may have made one, and only the sent offers say. What the worker
   * is doing about it by itself is waited for.
   */
  async function notByHand(orderId: string): Promise<Problem | null> {
    await ownWork(orderId);
    return sending.has(orderId) ? BEING_SENT : earlierInTheWay(orderId);
  }

  /** The earlier attempt's part of `notByHand`: the sent offers are looked at when there was one. */
  async function earlierInTheWay(orderId: string): Promise<Problem | null> {
    const attempt = (await records())[orderId];
    if (attempt === undefined || attempt.outcome === 'refused') return null;
    const look = await lookForOffers(attempt);
    if (look.state === 'read') return look.inTheWay;
    return holdsUnread(attempt) ? look.problem : null;
  }

  /** One look at the sent offers for what an attempt came to. */
  async function lookForOffers(attempt: SendRecord): Promise<
    | { readonly state: 'read'; readonly inTheWay: Problem | null }
    | { readonly state: 'unread'; readonly problem: Problem; readonly sellerMaySay: boolean }
    /** Steam was not asked: Floatline does not say, or no longer, what to look for. */
    | { readonly state: 'no_look'; readonly problem: Problem }
  > {
    const list = await toLookFor();
    const sale = list?.sales.find((item) => item.orderId === attempt.orderId);
    if (list === null || sale === undefined) {
      return { state: 'no_look', problem: { message: MAY_BE_OUT, retry: true } };
    }
    const checked = await steamSession(list.steamId);
    if (!checked.ok) {
      const { account, sellerMaySay } = checked;
      const message = `${STEAM_NOT_READY[account]} ${MAY_BE_OUT}`;
      return { state: 'unread', problem: { message, retry: mayRetry(account) }, sellerMaySay };
    }
    await noteRead(attempt, sale, checked.offers);
    return { state: 'read', inTheWay: stillInTheWay(attempt, sale, checked.offers) };
  }

  /** Why, with the sent offers read, an earlier attempt still stops an offer by hand; or null. */
  function stillInTheWay(
    earlier: SendRecord,
    sale: ExtensionSaleToFollow,
    offers: OffersRead,
  ): Problem | null {
    if (openOfferFor(sale, offers.entries) !== null) return { message: MAY_BE_OUT, retry: false };
    const blocked = blockedByEarlier(earlier, sale, offers, 'click');
    return blocked?.state === 'not_sent' ? blocked.problem : null;
  }

  /**
   * The seller pressed send on Steam's own page: asked once more whether an offer may be out, since
   * the page may have been open since before this worker sent one, and written down as this worker's
   * own attempts are, before Steam is asked. Under the same lock: of the two, one goes.
   */
  async function startByHand(sale: ExtensionSaleToSend): Promise<ByHandStart> {
    const { orderId } = sale;
    const notNow = (problem: Problem): ByHandStart => ({
      state: 'not_now',
      problem,
      fallback: 'sent_offers',
      atWork: problem === BEING_SENT,
    });
    await ownWork(orderId);
    if (sending.has(orderId)) return notNow(BEING_SENT);
    sending.add(orderId);
    try {
      const inTheWay = await earlierInTheWay(orderId);
      if (inTheWay !== null) return notNow(inTheWay);
      const startedAt = deps.now().toISOString();
      await writeRecord({
        orderId,
        partnerAccountId: sale.partnerAccountId,
        assetId: sale.assetIds[0] ?? '',
        startedAt,
        outcome: 'sending',
        tradeOfferId: null,
      });
      return { state: 'go', startedAt };
    } finally {
      sending.delete(orderId);
    }
  }

  /** What came of the send `startByHand` let go. Of a newer attempt that page has nothing to say. */
  async function endByHand(orderId: string, startedAt: string, end: ByHandEnd): Promise<void> {
    const attempt = (await records())[orderId];
    if (attempt?.startedAt !== startedAt) return;
    const sale = {
      orderId,
      step: 'send',
      reference: (await views())[orderId]?.reference ?? '',
    } as const;
    switch (end.state) {
      case 'sent':
        await amendRecord(attempt, {
          outcome: 'sent',
          tradeOfferId: end.tradeOfferId,
          settled: false,
        });
        await noteProblem(sale, null, null);
        return;
      case 'none_made':
        await amendRecord(attempt, { outcome: 'refused' });
        await noteProblem(sale, null, null);
        return;
      case 'unknown':
        await amendRecord(attempt, { outcome: 'unknown', settled: false });
        await noteProblem(sale, { message: MAY_BE_OUT, retry: false }, 'sent_offers');
        return;
    }
  }

  async function reportSent(
    sale: ExtensionSaleToFollow,
    tradeOfferId: string,
    assetId: string,
    confirmation: OfferConfirmation,
    already: boolean,
  ): Promise<SendOutcome> {
    const report = await deps.report({
      kind: 'offer',
      orderId: sale.orderId,
      body: {
        tradeOfferId,
        partnerAccountId: sale.buyer.partnerAccountId,
        assetIds: [assetId],
        confirmation,
      },
    });
    await noteProblem(sale, null, null);
    if (confirmation !== 'none' && (await deps.tellsToConfirm())) {
      await storage.notify(confirmNotice(sale, tradeOfferId, confirmation));
    }
    return { state: 'sent', tradeOfferId, confirmation, already, report };
  }

  async function sendUnlocked(
    orderId: string,
    trigger: 'click' | 'automatic',
  ): Promise<SendOutcome> {
    const listed = await toFollow();
    if (!listed.ok) {
      return listed.problem === null
        ? notSent('not_paired', {
            message: 'This extension is not paired with your Floatline account.',
            retry: false,
          })
        : (await mayBeOut(orderId))
          ? notSent(
              'floatline_failed',
              { message: `${listed.problem.message} ${MAY_BE_OUT}`, retry: listed.problem.retry },
              'sent_offers',
            )
          : notSent('floatline_failed', listed.problem);
    }
    const sale = listed.list.sales.find((item) => item.orderId === orderId);
    if (
      (sale?.step === 'confirm' || sale?.step === 'wait_for_buyer') &&
      sale.offer !== null &&
      trigger === 'click'
    ) {
      // Floatline names the sale's open offer already: that is the answer, and nothing is sent.
      return {
        state: 'sent',
        tradeOfferId: sale.offer.tradeOfferId,
        confirmation: sale.step === 'confirm' ? 'mobile' : 'none',
        already: true,
        report: { state: 'replayed' },
      };
    }
    if (sale?.step !== 'send') {
      return notSent('not_to_send', {
        message: 'Floatline is not waiting for an offer for this sale.',
        retry: false,
      });
    }
    const link = steamTradeLink(sale.buyerTradeUrl ?? '');
    if (
      link?.partnerAccountId !== sale.buyer.partnerAccountId ||
      steamIdOf(link.partnerAccountId) !== sale.buyer.steamId
    ) {
      return notSent('not_a_trade_link', { message: NOT_A_TRADE_LINK, retry: false });
    }
    const checked = await steamSession(listed.list.steamId);
    if (!checked.ok) return remember(sale, await steamNotSent(orderId, checked));
    const { session, offers } = checked;

    // Another followed sale's named offer is never taken for this one's.
    const named = namedByOthers(sale, listed.list.sales);
    const open = openOfferFor(
      sale,
      offers.entries.filter((offer) => !named.has(offer.tradeOfferId)),
    );
    if (open !== null) {
      if (!isExactOffer(open, sale)) {
        return remember(
          sale,
          notSent(
            'other_offer_open',
            {
              message:
                'An offer of yours to this buyer already gives this item with something else, or asks for something. Cancel it in Steam, then send again.',
              retry: false,
            },
            'sent_offers',
          ),
        );
      }
      const kept =
        (await tidyDuplicates(session, sale, offers.entries, null, listed.list.sales)).keep ?? open;
      const given = kept.itemsToGive[0]?.assetId ?? sale.copy.assetId;
      await writeRecord({
        orderId,
        partnerAccountId: sale.buyer.partnerAccountId,
        assetId: given,
        startedAt: deps.now().toISOString(),
        outcome: 'sent',
        tradeOfferId: kept.tradeOfferId,
      });
      return reportSent(sale, kept.tradeOfferId, given, confirmationOfOffer(kept), true);
    }

    if (takenOfferFor(sale, offers.entries) !== null) {
      return remember(
        sale,
        notSent(
          'already_sent',
          { message: 'The buyer took an offer for this sale already.', retry: false },
          'sent_offers',
        ),
      );
    }

    const earlier = (await records())[orderId];
    if (earlier !== undefined) {
      await noteRead(earlier, sale, offers);
      const blocked = blockedByEarlier(earlier, sale, offers, trigger);
      if (blocked !== null) return remember(sale, blocked);
    }

    const page = await steam.newOfferPage(link);
    if (!page.ok) {
      const account = await accountAfterFailure(page.failure, 'signed_out');
      // The sent offers were read a moment ago, and no earlier attempt stands in the way.
      return remember(
        sale,
        notSent(
          `steam_${account}`,
          { message: `${STEAM_NOT_READY[account]} Nothing was sent.`, retry: true },
          account === 'unavailable' ? 'trade_offer_page' : null,
        ),
      );
    }
    if (page.value.signedInSteamId !== null && page.value.signedInSteamId !== session.steamId) {
      return remember(
        sale,
        notSent('steam_other_account', {
          message: `${STEAM_NOT_READY.other_account} Nothing was sent.`,
          retry: false,
        }),
      );
    }
    const message = offerMessage(sale.reference);
    const checks = checkOffer(
      {
        partnerSteamId: page.value.partnerSteamId,
        partnerName: null,
        mine: [
          {
            appid: CS2_APP_ID,
            contextid: CS2_TRADABLE_CONTEXT,
            assetid: sale.copy.assetId,
            amount: 1,
          },
        ],
        theirs: [],
        myCurrencies: 0,
        theirCurrencies: 0,
        message,
        holdDaysMine: page.value.holdDaysMine,
        holdDaysTheirs: page.value.holdDaysTheirs,
      },
      {
        partnerAccountId: sale.buyer.partnerAccountId,
        assetId: sale.copy.assetId,
        reference: sale.reference,
      },
    );
    if (!allPass(checks)) {
      const failed = checks.find((check) => check.state === 'fail');
      const why = failed?.state === 'fail' ? failed.why : 'A check failed.';
      return remember(
        sale,
        notSent(failed?.id === 'no_hold' ? 'steam_would_hold' : 'checks_failed', {
          message: `${why} Nothing was sent.`,
          retry: false,
        }),
      );
    }

    // Written down when nothing but the request is left, before Steam is asked: after a restart
    // or a lost answer, this is what makes the worker look before it would ever send again.
    const attempt = { startedAt: '', late: false, paused: false };
    // The deadline is on Floatline's clock. This machine's may be wrong; Steam's, which came with
    // the sent offers, is taken for the true time, counted from when that read began: however long
    // it took, the time left is never taken for more than it is. Without Steam's time nothing is
    // stopped here: a clock running fast would stop a good send, and Floatline refuses a late one.
    const steamAhead = offers.serverTime === null ? null : offers.serverTime - offers.readAt;
    const record = (outcome: SendRecord['outcome'], tradeOfferId: string | null = null) =>
      writeRecord({
        orderId,
        partnerAccountId: sale.buyer.partnerAccountId,
        assetId: sale.copy.assetId,
        startedAt: attempt.startedAt,
        outcome,
        tradeOfferId,
      });
    const answer = await steam.sendOffer({
      session,
      partnerSteamId: sale.buyer.steamId,
      link,
      assetId: sale.copy.assetId,
      message,
      justBefore: async () => {
        // Paused since the worker began: its own send stops here, and a press is the seller's word.
        attempt.paused = trigger === 'automatic' && (await waitsForPause(sale.sendBy));
        if (attempt.paused) return false;
        const now = deps.now();
        attempt.late =
          sale.sendBy !== null &&
          steamAhead !== null &&
          now.getTime() + steamAhead + REPORT_MARGIN_MS >= new Date(sale.sendBy).getTime();
        if (attempt.late) return false;
        attempt.startedAt = now.toISOString();
        await record('sending');
        return true;
      },
    });
    if (answer.ok) {
      await record('sent', answer.value.tradeOfferId);
      // Right after: a second offer the browser's own repeat made is cancelled at once.
      const after = await steam.sentOffers(session);
      if (after.ok) {
        await tidyDuplicates(
          session,
          sale,
          after.value.entries,
          answer.value.tradeOfferId,
          listed.list.sales,
        );
      }
      return reportSent(
        sale,
        answer.value.tradeOfferId,
        sale.copy.assetId,
        answer.value.confirmation,
        false,
      );
    }
    const failure = answer.failure;
    if (failure.kind === 'not_asked') {
      // Nothing went to Steam, so nothing was attempted: no record, and the next press may send.
      if (attempt.paused) {
        return notSent('paused', { message: 'You paused sending. Nothing was sent.', retry: true });
      }
      if (attempt.late) {
        return remember(
          sale,
          notSent('not_to_send', {
            message: 'The time to send this offer is over. Nothing was sent.',
            retry: false,
          }),
        );
      }
      return remember(
        sale,
        notSent(
          'not_asked',
          { message: 'The browser stopped the offer. Nothing was sent.', retry: true },
          'trade_offer_page',
        ),
      );
    }
    const ruledOut =
      failure.kind === 'session_ended' || (failure.kind === 'refused' && failure.ruledOut);
    await record(ruledOut ? 'refused' : 'unknown');
    switch (failure.kind) {
      case 'refused':
        if (!failure.ruledOut) {
          return remember(
            sale,
            notSent(
              'steam_unknown',
              {
                message: `Steam answered: “${failure.message ?? ''}” ${MAY_BE_OUT}`,
                retry: false,
              },
              'sent_offers',
            ),
          );
        }
        return remember(
          sale,
          notSent(
            'steam_refused',
            {
              message:
                failure.message === null
                  ? 'Steam refused the offer.'
                  : `Steam did not send the offer: “${failure.message}” Nothing is sent again by itself.`,
              retry: false,
            },
            'trade_offer_page',
          ),
        );
      case 'session_ended':
        await setAccount('signed_out');
        return remember(
          sale,
          notSent(
            'steam_refused',
            { message: `${STEAM_NOT_READY.signed_out} Nothing was sent.`, retry: true },
            'trade_offer_page',
          ),
        );
      case 'sent_away':
      case 'unreachable':
      case 'unexpected':
        return remember(
          sale,
          notSent(
            'steam_unknown',
            {
              message:
                'Steam did not say whether it sent the offer. Look at your sent offers before anything else; the extension will not send it again by itself.',
              retry: false,
            },
            'sent_offers',
          ),
        );
    }
  }

  /** Why an earlier attempt for the sale stops this one, or null when it may go. */
  function blockedByEarlier(
    earlier: SendRecord,
    sale: ExtensionSaleToFollow,
    offers: OffersRead,
    trigger: 'click' | 'automatic',
  ): SendOutcome | null {
    if (trigger === 'automatic') {
      return notSent('needs_click', {
        message: TRIED_BEFORE,
        retry: false,
      });
    }
    // An offer Steam made since that attempt means it went out. One that has ended without a trade
    // settles the attempt: nobody can accept it any more, and the sale may be sent again.
    const standing = stands(earlier, sale, offers);
    if (earlier.settled === true && !standing) return null;
    if (earlier.outcome === 'sent') {
      const offer = offers.entries.find((item) => item.tradeOfferId === earlier.tradeOfferId);
      if (offer === undefined || !ENDED_WITHOUT_TRADE.has(offer.state)) {
        return notSent(
          'already_sent',
          {
            message: 'An offer for this sale was sent already. Look at your sent offers in Steam.',
            retry: false,
          },
          'sent_offers',
        );
      }
      return null;
    }
    // By when the read began: the follow or the send it came with may have gone on for a while.
    if (offers.readAt - new Date(earlier.startedAt).getTime() < UNKNOWN_SEND_PAUSE_MS) {
      return notSent('wait', {
        message:
          'Steam may still be making the last offer for this sale. Look again in two minutes.',
        retry: true,
      });
    }
    if (standing) {
      return notSent(
        'already_sent',
        {
          message: 'Steam made an offer for this sale already. Look at your sent offers in Steam.',
          retry: false,
        },
        'sent_offers',
      );
    }
    return null;
  }

  /**
   * The offers for the sale Steam made since an attempt. Steam's times are on Steam's clock: the
   * record's time is moved onto it by how far this machine's clock is from Steam's (its `Date` header),
   * or, without that, the look reaches an hour further back, so a clock running fast cannot hide one.
   */
  function madeSince(
    attempt: SendRecord,
    sale: ExtensionSaleToFollow,
    { entries, serverTime }: OffersRead,
  ): readonly ObservedOffer[] {
    const skew = serverTime === null ? 0 : serverTime - deps.now().getTime();
    const margin = serverTime === null ? CLOCK_MARGIN_WITHOUT_STEAM_MS : UNKNOWN_SEND_PAUSE_MS;
    const from = new Date(attempt.startedAt).getTime() + skew - margin;
    return entries.filter(
      (offer) => offerConcerns(offer, sale) && offer.timeCreated * 1000 >= from,
    );
  }

  /** Whether an offer made since an attempt could still become a trade, or has. */
  function stands(attempt: SendRecord, sale: ExtensionSaleToFollow, offers: OffersRead): boolean {
    return madeSince(attempt, sale, offers).some((offer) => !ENDED_WITHOUT_TRADE.has(offer.state));
  }

  async function remember(sale: ExtensionSaleToFollow, outcome: SendOutcome): Promise<SendOutcome> {
    // The worker declining to try again keeps the seller looking at why the last try failed.
    if (outcome.state === 'not_sent' && outcome.reason !== 'needs_click') {
      await noteProblem(sale, outcome.problem, outcome.fallback);
    }
    return outcome;
  }

  /**
   * Sends go one at a time, each from its first question to Steam's answer: a sale that waits has
   * been asked nothing and has written nothing, so what it is sent on is true when it is sent.
   * (One header rule holds one buyer's page, too: `steam/referer-rule.ts`.)
   */
  let lastSend: Promise<unknown> = Promise.resolve();
  function inSendTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = lastSend.then(work);
    // A send that failed fails its own caller; the next one still gets its turn.
    lastSend = turn.catch(() => undefined);
    return turn;
  }

  async function sendLocked(orderId: string, trigger: 'click' | 'automatic'): Promise<SendOutcome> {
    if (sending.has(orderId)) {
      return notSent('busy', BEING_SENT);
    }
    sending.add(orderId);
    try {
      const outcome = await inSendTurn(() => sendUnlocked(orderId, trigger));
      if (FLOATLINE_RECORDER) {
        watch?.note(
          'send',
          outcome.state === 'sent'
            ? {
                trigger,
                state: 'sent',
                already: outcome.already,
                confirmation: outcome.confirmation,
              }
            : { trigger, state: 'not_sent', reason: outcome.reason },
        );
      }
      return outcome;
    } finally {
      sending.delete(orderId);
    }
  }

  /** The worker's own send, once it has looked. */
  function sendByItself(orderId: string): Promise<SendOutcome> {
    const work = sendLocked(orderId, 'automatic').finally(() => byItself.delete(orderId));
    byItself.set(orderId, work);
    return work;
  }

  /** What the worker's own work at a sale's offer comes to; null when it is at none, that failed, or it takes too long. */
  async function ownWork(orderId: string): Promise<SendOutcome | null> {
    const work = byItself.get(orderId);
    if (work === undefined) return null;
    return Promise.race([work.catch(() => null), deps.wait(PRESS_WAITS_MS).then(() => null)]);
  }

  /**
   * The seller's Send, from the popup or the site: the one thing that sends a sale's offer again after a
   * try, and one never tried goes at once. Pressed while the worker is at that offer by itself, what comes
   * of that is the answer: one press asks Steam for one offer. Only where the worker would not send it
   * without a press does this one go on. Follows at once after an offer went out.
   */
  async function send(orderId: string): Promise<SendOutcome> {
    const own = await ownWork(orderId);
    const waited = own === null || (own.state === 'not_sent' && LEFT_TO_A_PRESS.has(own.reason));
    const outcome = waited ? await sendLocked(orderId, 'click') : own;
    if (outcome.state === 'sent') await follow();
    return outcome;
  }

  // Cancelling.

  const cancelling = new Set<string>();

  function notCancelled(
    reason: Extract<CancelOutcome, { state: 'not_cancelled' }>['reason'],
    problem: Problem,
    fallback: Fallback = null,
  ): CancelOutcome {
    return { state: 'not_cancelled', reason, problem, fallback };
  }

  async function cancelUnlocked(
    orderId: string,
    trigger: 'click' | 'automatic',
  ): Promise<CancelOutcome> {
    const listed = await toFollow();
    if (!listed.ok) {
      return listed.problem === null
        ? notCancelled('not_paired', {
            message: 'This extension is not paired with your Floatline account.',
            retry: false,
          })
        : notCancelled('floatline_failed', listed.problem);
    }
    const sale = listed.list.sales.find((item) => item.orderId === orderId);
    if (
      sale === undefined ||
      !(
        (sale.step === 'cancel_offer' && sale.offer !== null) ||
        (sale.orderEnded && sale.step !== 'cancel_offer')
      )
    ) {
      return notCancelled('not_to_cancel', {
        message: 'Floatline is not waiting for this offer to be canceled.',
        retry: false,
      });
    }
    const tradeOfferId = sale.offer?.tradeOfferId ?? null;
    // An offer another followed sale names is never cancelled for this one.
    const named = namedByOthers(sale, listed.list.sales);
    const leftovers = sale.step !== 'cancel_offer';
    const targets = (entries: readonly ObservedOffer[]) =>
      entries.filter(
        (offer) =>
          isOpenOffer(offer) &&
          offerConcerns(offer, sale) &&
          !named.has(offer.tradeOfferId) &&
          // By itself it cancels only a leftover that asks for nothing back.
          !(leftovers && trigger === 'automatic' && !asksNothingBack(offer)),
      );
    const checked = await steamSession(listed.list.steamId);
    if (!checked.ok) {
      return notCancelled(
        `steam_${checked.account}`,
        {
          message: `${STEAM_NOT_READY[checked.account]} The offer is still open.`,
          retry: mayRetry(checked.account),
        },
        checked.account === 'unreadable' || checked.account === 'unavailable'
          ? 'sent_offers'
          : null,
      );
    }
    const { session, offers } = checked;
    // Every open offer that gives the copy to the buyer, exact or not, and the one the sale names:
    // none may outlive the sale, or the buyer could accept it after being refunded.
    const open = targets(offers.entries);
    if (open.length === 0) {
      if (leftovers) return { state: 'over' };
      const own = offers.entries.find((item) => item.tradeOfferId === tradeOfferId);
      if (own === undefined) {
        return notCancelled(
          'not_found',
          {
            message: 'Steam does not list this offer among your sent ones. Look in Steam.',
            retry: false,
          },
          'sent_offers',
        );
      }
      return { state: 'over' };
    }
    const refused: string[] = [];
    const done: string[] = [];
    let steamSaid: string | null = null;
    for (const offer of open) {
      const answer = await steam.cancelOffer(session, offer.tradeOfferId);
      if (answer.ok) done.push(offer.tradeOfferId);
      else {
        refused.push(offer.tradeOfferId);
        if (answer.failure.kind === 'refused') steamSaid ??= answer.failure.message;
      }
    }
    // The word is given only once a fresh read shows none of them open.
    const again = await steam.sentOffers(session);
    const stillOpen = again.ok
      ? targets(again.value.entries).map((offer) => offer.tradeOfferId)
      : null;
    if (trigger === 'automatic') {
      await tellCanceled(
        sale,
        done.filter((offerId) => stillOpen?.includes(offerId) !== true),
      );
    }
    if (refused.length > 0 || stillOpen === null || stillOpen.length > 0) {
      const left = [...new Set([...refused, ...(stillOpen ?? [])])];
      const problem: Problem = {
        message:
          stillOpen === null && refused.length === 0
            ? 'Steam did not show whether the offers are canceled. Look on your sent offers page; Floatline was not told.'
            : `Steam did not cancel ${left.length === 1 ? 'offer' : 'offers'} ${left.join(', ')}${
                steamSaid === null ? '' : ` (“${steamSaid}”)`
              }. Cancel ${left.length === 1 ? 'it' : 'them'} on your sent offers page; Floatline was not told.`,
        retry: false,
      };
      await noteProblem(sale, problem, 'sent_offers');
      return notCancelled('steam_refused', problem, 'sent_offers');
    }
    await noteProblem(sale, null, null);
    // A leftover of an ended sale: Floatline is told by the follow, not by a cancel word.
    if (leftovers) return { state: 'cleared' };
    const report = await deps.report({ kind: 'cancelled', orderId });
    return { state: 'cancelled', report };
  }

  /**
   * Nobody pressed Cancel, and the offer may have been the seller's own to that buyer: each is told once,
   * by the item, and the popup keeps it said.
   */
  async function tellCanceled(
    sale: ExtensionSaleToFollow,
    offerIds: readonly string[],
  ): Promise<void> {
    if (offerIds.length === 0) return;
    const item = sale.copy.marketHashName;
    await noteView(sale, { canceledItem: item });
    for (const offerId of offerIds) {
      await storage.notify(canceledNotice(sale.reference, offerId, item));
    }
  }

  async function cancelLocked(
    orderId: string,
    trigger: 'click' | 'automatic',
  ): Promise<CancelOutcome> {
    if (cancelling.has(orderId)) {
      return notCancelled('busy', { message: 'This offer is being canceled now.', retry: false });
    }
    cancelling.add(orderId);
    try {
      const outcome = await cancelUnlocked(orderId, trigger);
      if (FLOATLINE_RECORDER) {
        watch?.note('cancel', {
          trigger,
          state: outcome.state,
          ...(outcome.state === 'not_cancelled' ? { reason: outcome.reason } : {}),
        });
      }
      return outcome;
    } finally {
      cancelling.delete(orderId);
    }
  }

  /** The seller's Cancel. Follows at once after. */
  async function cancel(orderId: string): Promise<CancelOutcome> {
    const outcome = await cancelLocked(orderId, 'click');
    if (outcome.state !== 'not_cancelled') await follow();
    return outcome;
  }

  // What the popup shows.

  /** As the last follow found it. */
  async function account(): Promise<SteamAccountState> {
    const parsed = steamAccountSchema.safeParse(
      await storage.readSession(TRADING_KEYS.steamAccount),
    );
    return parsed.success ? parsed.data : 'not_checked';
  }

  /**
   * Whether Steam in this browser is the seller's account, compared now by the browser's own sign-in
   * cookie, which is what Steam goes by. It asks Steam nothing, so it is compared whether or not
   * there is a sale to follow; whether Steam still takes the session is what a follow found.
   */
  async function accountNow(sellerSteamId: string): Promise<SteamAccountState> {
    const found = await account();
    const { account: here } = await deps.steam.cookies();
    if (here.state !== 'signed_in') {
      return found === 'not_checked' || found === 'other_account' ? 'signed_out' : found;
    }
    if (here.steamId !== sellerSteamId) return 'other_account';
    switch (found) {
      case 'not_checked':
      case 'other_account':
      case 'found':
        return 'found';
      // What the last look said of the session stands until the next one.
      case 'signed_out':
      case 'ended':
      case 'unreadable':
      case 'unavailable':
        return found;
    }
  }

  return {
    follow,
    followForPopup,
    watchOffers,
    forgetOpenOffers,
    send,
    cancel,
    account,
    accountNow,
    views,
    triedBefore,
    maybeOut,
    sentHere,
    waitsForPause,
    isAtWork,
    notByHand,
    startByHand,
    endByHand,
    toAskSeller,
    takeSellersWord,
    steamOpened,
    sessionRenewed: () => sessions.renewed(),
  };
}

export type Trading = ReturnType<typeof createTrading>;

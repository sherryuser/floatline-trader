/**
 * The background worker's work, apart from the browser's APIs (`Platform`) so that it can be
 * tested on its own. It alone holds the token and talks to Floatline's API: the popup, the welcome
 * page and the scripts on Steam's pages ask it, and it answers.
 */
import { z } from 'zod';
import type { ApiFailure, FloatlineApi } from '../api/client.ts';
import {
  extensionSaleToSendSchema,
  extensionTokenSchema,
  reportOfferBodySchema,
  sellerReadinessSchema,
  steamSightSchema,
} from '../contract.ts';
import type { ExtensionPopupResponse, ExtensionSaleToSend, SellerSale } from '../contract.ts';
import { CHANGED_KEYS, DEFAULT_SETTINGS, settingsSchema } from '../messages.ts';
import { hasOfferToMake } from '../sale/stage.ts';
import { NOT_A_TRADE_LINK, steamTradeLink } from '../sale/trade-link.ts';
import { isSignIn, troubleOf, troubleTitle } from '../sale/trouble.ts';
import type {
  PairFailure,
  Problem,
  Request,
  Responses,
  SaleOpened,
  Settings,
  SteamAccountState,
} from '../messages.ts';
import { createTrading } from './trading.ts';
import type { SteamAccess, SteamWatch } from './trading.ts';
import { readSignInCookies } from './steam/answers.ts';
import { createSteamSight } from './steam/sight.ts';
import { createSteamRequests } from './steam/web.ts';

/** Gold: something to do. Coral: something stands in the way of the seller's sales. */
export type BadgeTone = 'gold' | 'coral';

export interface Platform {
  /**
   * The token, kept apart from everything else: in the extension origin's own IndexedDB, which
   * no content script can reach (`token-store.ts`), never in `chrome.storage`.
   */
  readToken(): Promise<unknown>;
  writeToken(token: string): Promise<void>;
  removeToken(): Promise<void>;
  readLocal(key: string): Promise<unknown>;
  writeLocal(key: string, value: unknown): Promise<void>;
  removeLocal(key: string): Promise<void>;
  readSession(key: string): Promise<unknown>;
  writeSession(key: string, value: unknown): Promise<void>;
  openTab(url: string): Promise<number | null>;
  /** Behind the seller's own tab, which stays in front; null when there is no window to open it in. */
  openTabBehind(url: string): Promise<number | null>;
  /** Closes such a tab, unless the seller has gone to it. */
  closeTabBehind(tabId: number): Promise<void>;
  notify(id: string, title: string, message: string): Promise<void>;
  /** The toolbar button's badge (four characters at most), what pointing at it says, and its color. */
  setBadge(text: string, title: string, tone: BadgeTone): Promise<void>;
  /** "Chrome on macOS": how Account › Trading setup will name this extension. */
  browserName(): string;
}

/**
 * Who asked: one of the extension's own pages, a script on a Steam page (with its tab), or the
 * Floatline site through `externally_connectable`, which may ask that a sale's offer be sent and whether
 * it may be made by hand (`SITE_REQUESTS`). Its other two messages, a pairing code and the word that a
 * sale changed, are taken in `worker.ts`.
 */
export type Sender =
  | { readonly from: 'extension_page' }
  | { readonly from: 'steam_page'; readonly tabId: number | null; readonly url: string }
  | { readonly from: 'site' };

const KEYS = {
  /**
   * Not the token: when the connection last changed, so that the extension's open pages redraw.
   * Nothing secret is kept in `chrome.storage`.
   */
  connection: CHANGED_KEYS.connection,
  settings: 'settings',
  known: 'knownSaleStates',
  seen: 'seenAlerts',
  pending: 'pendingReports',
  tabSales: 'tabSales',
  toSend: 'salesToSend',
  disconnectUnconfirmed: 'disconnectUnconfirmed',
  /** In session storage: what the badge is made of, as Floatline last said it (`badgeSchema`). */
  badge: 'badge',
  /** In session storage: the sales with something to do at the last poll, which the worker has followed for. */
  followedFor: 'followedFor',
} as const;

/**
 * Steam's own page that renews an ended session, or signs the seller in, and then shows their trade
 * offers: a seller Steam still remembers is back without typing anything.
 */
export const STEAM_SIGN_IN_PATH = '/login/home/?goto=my%2Ftradeoffers';

/**
 * Steam's page that makes a new session token from the sign-in this browser remembers, and sends the browser on to `redir`: the
 * one its other pages send an ended session to. On Steam's sign-in host, where the extension reads nothing and asks for
 * no permission: a tab opens there, and Steam's cookie changes, or does not.
 */
export const STEAM_RENEW_PATH = '/jwt/refresh';

/** Between two polls the Floatline site asks for. */
export const LOOK_GAP_MS = 3_000;

/** Between two looks at Steam that a changed cookie asks for: shorter than a worker idles. */
export const COOKIE_LOOK_GAP_MS = 20_000;

/** What opening Steam's own page mends. */
const NEEDS_STEAM: ReadonlySet<SteamAccountState> = new Set(['ended', 'signed_out']);

/** What a Steam page's script may ask. Everything else is for the extension's own pages. */
const STEAM_PAGE_REQUESTS: ReadonlySet<Request['kind']> = new Set([
  'trade_page_sale',
  'by_hand_start',
  'by_hand_end',
  'report_offer',
  'sent_offers_page',
  'report_cancelled',
  'inventory_overlay',
]);

/**
 * What the Floatline site may ask, each of one sale named by its order id alone: to send its offer, and
 * whether the seller may make it by hand.
 */
const SITE_REQUESTS: ReadonlySet<Request['kind']> = new Set(['send_offer', 'by_hand_allowed']);

/** A Steam that answers nothing: what a service made without one talks to. */
const UNREACHABLE_STEAM: SteamAccess = {
  requests: (seen) =>
    createSteamRequests(
      { community: 'https://steamcommunity.com', api: 'https://api.steampowered.com' },
      {
        fetch: () => Promise.reject(new TypeError('No Steam was given')),
        withReferer: (_referer, send) => send(),
        seen,
      },
    ),
  cookies: () => Promise.resolve(readSignInCookies(null, null)),
};

export interface ServiceOptions {
  readonly steam?: SteamAccess;
  /** Steam's community, as the build names it: where Open Steam goes. */
  readonly steamOrigin?: string;
  /** Steam's sign-in host, as the build names it: opened in a tab, never asked. */
  readonly steamLoginOrigin?: string;
  readonly now?: () => Date;
  /** Waits by the browser's own clock, unless a test says otherwise. */
  readonly wait?: (ms: number) => Promise<void>;
  /** From 0 up to 1, as `Math.random`, which it is unless a test says otherwise. */
  readonly chance?: () => number;
  /** What an addition hears of its work with Steam (`Addition` in `worker.ts`). */
  readonly watch?: SteamWatch | null;
}

const knownSchema = z.record(z.string(), z.string());
const seenSchema = z.array(z.string());
const badgeSchema = z
  .object({
    steamId: z.string(),
    readiness: sellerReadinessSchema,
    steam: steamSightSchema.nullable(),
    /** Whether they have anything for sale or an open sale: nothing stands in the way of nothing. */
    sells: z.boolean(),
    /** Their offers to send or to confirm. */
    offers: z.number(),
  })
  .nullable();
const tabSalesSchema = z.record(z.string(), z.string());
const pendingSchema = z.array(
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('offer'), orderId: z.uuid(), body: reportOfferBodySchema }),
    z.object({ kind: z.literal('cancelled'), orderId: z.uuid() }),
  ]),
);
type PendingReport = z.infer<typeof pendingSchema>[number];

const NOT_PAIRED: Problem = {
  message:
    'This extension is not paired with your Floatline account. Pair it again from Floatline.',
  retry: false,
};

const SIGN_IN_TO_STEAM: Problem = {
  message:
    'Steam is signed out in this browser. Sign in with the account you use on Floatline, then connect again.',
  retry: true,
};

/** Floatline's refusals by their codes, in words for a seller. One that is not here is shown in the API's own. */
export const REFUSALS: Readonly<Record<string, string>> = {
  extension_unauthenticated: NOT_PAIRED.message,
  pairing_code_not_valid:
    'That code is not valid. A code works once, for ten minutes. Get a new one on Floatline.',
  selling_not_open: 'Selling on Floatline is closed right now.',
  sale_not_found: 'Floatline does not know this sale.',
  sale_not_awaiting_offer:
    'Floatline is no longer waiting for an offer for this sale. Its send deadline may have passed.',
  offer_not_to_buyer: 'Floatline did not take the report: the offer did not go to the buyer.',
  offer_without_copy:
    'Floatline did not take the report: the offer does not give exactly the sold item.',
  offer_not_to_cancel: 'Floatline is not waiting for this offer to be canceled.',
  selling_busy: 'Floatline took too long to answer. Nothing changed; try again.',
  pairing_busy: 'Floatline took too long to answer. Nothing changed; try again.',
};

/** The refusals that say nothing changed and the same request may simply be sent again. */
const RETRYABLE_REFUSALS: ReadonlySet<string> = new Set(['selling_busy', 'pairing_busy']);

const PAIR_FAILURES: ReadonlySet<string> = new Set([
  'pairing_code_not_valid',
  'steam_account_mismatch',
  'too_many_pairing_attempts',
  'pairing_busy',
]);

function pairFailureOf(failure: ApiFailure): PairFailure {
  if (failure.kind === 'refused' && PAIR_FAILURES.has(failure.code)) {
    switch (failure.code) {
      case 'pairing_code_not_valid':
        return 'pairing_code_not_valid';
      case 'steam_account_mismatch':
        return 'steam_account_mismatch';
      case 'pairing_busy':
        return 'pairing_busy';
      default:
        return 'too_many_pairing_attempts';
    }
  }
  return 'failed';
}

function refusalProblem(code: string): Problem {
  return { message: REFUSALS[code] ?? code, retry: false };
}

export function problemOf(failure: ApiFailure): Problem {
  switch (failure.kind) {
    case 'unreachable':
      return { message: 'Floatline cannot be reached. Check your connection.', retry: true };
    case 'unexpected':
      return {
        message: 'Floatline answered something this version cannot read. Update the extension.',
        retry: false,
      };
    case 'refused': {
      if (failure.status === 429) {
        const minutes =
          failure.retryAfterSeconds === null
            ? null
            : Math.max(1, Math.ceil(failure.retryAfterSeconds / 60));
        return {
          message:
            minutes === null
              ? 'Too many attempts. Try again later.'
              : `Too many attempts. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`,
          retry: false,
        };
      }
      return {
        message: REFUSALS[failure.code] ?? failure.message,
        retry: RETRYABLE_REFUSALS.has(failure.code),
      };
    }
  }
}

function sameTradeLink(a: string, b: string): boolean {
  try {
    const left = new URL(a);
    const right = new URL(b);
    return (
      left.searchParams.get('partner') === right.searchParams.get('partner') &&
      left.searchParams.get('token') === right.searchParams.get('token')
    );
  } catch {
    return false;
  }
}

function isNewTradeOfferPage(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.origin === 'https://steamcommunity.com' && parsed.pathname === '/tradeoffer/new/';
  } catch {
    return false;
  }
}

/** A sale the buyer has accepted, as far as the API's states show it: the copy left the seller. */
function isPastSent(state: SellerSale['state']['state']): boolean {
  return state === 'in_protection' || state === 'delivered' || state === 'paid';
}

export function createService(
  api: FloatlineApi,
  platform: Platform,
  siteOrigin: string,
  options: ServiceOptions = {},
) {
  async function connectionChanged(): Promise<void> {
    await platform.writeLocal(KEYS.connection, new Date().toISOString());
  }

  /** One pairing at a time: two codes arriving together must not both be exchanged. */
  let pairingUnderWay = false;

  async function token(): Promise<string | null> {
    const parsed = extensionTokenSchema.safeParse(await platform.readToken());
    return parsed.success ? parsed.data : null;
  }

  async function unconfirmed(): Promise<boolean> {
    return (await platform.readLocal(KEYS.disconnectUnconfirmed)) === true;
  }

  async function settings(): Promise<Settings> {
    const parsed = settingsSchema.safeParse(await platform.readLocal(KEYS.settings));
    return parsed.success ? parsed.data : DEFAULT_SETTINGS;
  }

  async function read<S extends z.ZodType>(
    key: string,
    schema: S,
    fallback: z.infer<S>,
    session = false,
  ) {
    const raw = session ? await platform.readSession(key) : await platform.readLocal(key);
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : fallback;
  }

  /** A token the API no longer takes is forgotten, so the extension asks to be paired again. */
  async function noteFailure(failure: ApiFailure): Promise<Problem> {
    if (failure.kind === 'refused' && failure.code === 'extension_unauthenticated') {
      await platform.removeToken();
      await connectionChanged();
      await forgetBadge();
    }
    return problemOf(failure);
  }

  async function salesToSend(): Promise<
    { ok: true; sales: readonly ExtensionSaleToSend[] } | { ok: false; problem: Problem }
  > {
    const held = await token();
    if (held === null) return { ok: false, problem: NOT_PAIRED };
    const answer = await api.salesToSend(held);
    if (answer.ok) {
      await platform.writeSession(KEYS.toSend, answer.value.sales);
      return { ok: true, sales: answer.value.sales };
    }
    if (answer.failure.kind === 'unreachable') {
      // The list read when the trade offer page opened, so that an offer sent while Floatline
      // cannot be reached is still checked against its sale and kept to report later.
      const kept = await read(KEYS.toSend, z.array(extensionSaleToSendSchema), [], true);
      if (kept.length > 0) return { ok: true, sales: kept };
    }
    return { ok: false, problem: await noteFailure(answer.failure) };
  }

  /** The seller has dealt with this sale: the popup's alert does not show it as new again. */
  async function markSeen(orderId: string): Promise<void> {
    const seen = await read(KEYS.seen, seenSchema, []);
    await platform.writeLocal(KEYS.seen, [...seen.slice(-199), orderId]);
  }

  /** Steam's own page for the sale's offer, in a tab, unless one may be out already. */
  async function openSale(orderId: string): Promise<SaleOpened> {
    const list = await salesToSend();
    const sale = list.ok ? list.sales.find((item) => item.orderId === orderId) : undefined;
    if (sale === undefined) return { opened: false, problem: null, fallback: null };
    const link = steamTradeLink(sale.buyerTradeUrl);
    if (link?.partnerAccountId !== sale.partnerAccountId) {
      return {
        opened: false,
        problem: { message: NOT_A_TRADE_LINK, retry: false },
        fallback: null,
      };
    }
    const maybeOut = await trading.notByHand(sale.orderId);
    if (maybeOut !== null) {
      return { opened: false, problem: maybeOut, fallback: 'sent_offers' };
    }
    const tabId = await platform.openTab(link.url);
    if (tabId !== null) {
      const tabs = await read(KEYS.tabSales, tabSalesSchema, {}, true);
      await platform.writeSession(KEYS.tabSales, { ...tabs, [String(tabId)]: sale.orderId });
    }
    await markSeen(sale.orderId);
    return { opened: true, problem: null, fallback: null };
  }

  async function popupData(): Promise<
    { ok: true; popup: ExtensionPopupResponse } | { ok: false; problem: Problem }
  > {
    const held = await token();
    if (held === null) return { ok: false, problem: NOT_PAIRED };
    const answer = await api.popup(held);
    if (!answer.ok) return { ok: false, problem: await noteFailure(answer.failure) };
    return { ok: true, popup: answer.value };
  }

  /** The offers to send or confirm, unless something stands in the way of them all. */
  async function showBadge(): Promise<void> {
    const known = await read(KEYS.badge, badgeSchema, null, true);
    if (known === null) return;
    const trouble = known.sells ? troubleOf(await trading.accountNow(known.steamId), known) : null;
    // Steam's own page is open behind the seller's to mend it.
    const mending = trouble !== null && isSignIn(trouble) && (await sight.renewing());
    if (trouble !== null && !mending) {
      await platform.setBadge('!', troubleTitle(trouble), 'coral');
      return;
    }
    const { offers } = known;
    const title = `${String(offers)} ${offers === 1 ? 'offer' : 'offers'} to send or confirm`;
    if (offers === 0) await clearBadge();
    else await platform.setBadge(String(offers), title, 'gold');
  }

  function clearBadge(): Promise<void> {
    return platform.setBadge('', 'Floatline', 'gold');
  }

  /** The connection is over, and with it what was known of the seller. */
  async function forgetBadge(): Promise<void> {
    await platform.writeSession(KEYS.badge, null);
    await clearBadge();
  }

  /** What Floatline said of the seller, kept for the badge: a follow shows it anew and asks Floatline nothing. */
  async function noteForBadge(popup: ExtensionPopupResponse): Promise<void> {
    const views = await trading.views();
    const { seller, steam: said, sales, liveListings } = popup;
    await platform.writeSession(KEYS.badge, {
      ...{ steamId: seller.steamId, readiness: seller.readiness, steam: said },
      sells: sales.length > 0 || (liveListings ?? 0) > 0,
      offers: sales.filter((sale) => hasOfferToMake(sale, views[sale.orderId])).length,
    } satisfies z.infer<typeof badgeSchema>);
  }

  async function withBadge<T>(work: Promise<T>): Promise<T> {
    const outcome = await work;
    await showBadge();
    return outcome;
  }

  /** Follows, and shows on the badge what that found of the Steam session. */
  async function follow(): Promise<void> {
    await trading.follow();
    if ((await token()) !== null) await showBadge();
  }

  const wait =
    options.wait ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));

  let lookedAt = Number.NEGATIVE_INFINITY;
  let lookComing = false;

  /**
   * Steam's sign-in cookie changed in this browser, in the tab opened for it or in any other: where
   * there is another token now, let Floatline have it, and where the session was what stood in the way
   * follow the sales again at once. Any script on a Steam page can change a cookie of that name as often
   * as it likes, so a look is made at most once in `COOKIE_LOOK_GAP_MS`; what came meanwhile is looked at
   * when that is over.
   */
  async function steamSignedIn(): Promise<void> {
    if (lookComing) return;
    if (!(await followsAgain()) && !(await sight.hasAnother())) return;
    // Asked again: the two questions took a moment, and another change may have come first.
    if (askedMeanwhile()) return;
    lookComing = true;
    const early = lookedAt + COOKIE_LOOK_GAP_MS - Date.now();
    if (early > 0) await wait(early);
    lookedAt = Date.now();
    // A change from here on may come after this look has read the cookie: it is another's.
    lookComing = false;
    await poll();
    if (await followsAgain()) await follow();
  }

  /** Whether the session was what stood in the way, and there is another one now. */
  async function followsAgain(): Promise<boolean> {
    return NEEDS_STEAM.has(await trading.account()) && (await trading.sessionRenewed());
  }

  function askedMeanwhile(): boolean {
    return lookComing;
  }

  /** Badge, notifications and the record of what was seen, from the popup's answer. */
  async function takeNotice(popup: ExtensionPopupResponse): Promise<void> {
    await noteForBadge(popup);
    await showBadge();
    const known = await read(KEYS.known, knownSchema, {});
    const firstLook = Object.keys(known).length === 0;
    const current = await settings();
    const next: Record<string, string> = {};
    for (const sale of popup.sales) {
      next[sale.orderId] = sale.state.state;
      const before = known[sale.orderId];
      if (firstLook) continue;
      if (before === undefined && sale.state.state === 'to_send' && current.notifyItemSold) {
        await platform.notify(
          `sold:${sale.orderId}`,
          'Item sold',
          `${sale.item.name}, ${sale.reference}.`,
        );
      }
      if (before === 'sent' && isPastSent(sale.state.state) && current.notifyBuyerAccepted) {
        await platform.notify(
          `accepted:${sale.orderId}`,
          'Buyer accepted',
          `The buyer accepted your offer for ${sale.reference}.`,
        );
      }
    }
    await platform.writeLocal(KEYS.known, next);
  }

  async function queue(report: PendingReport): Promise<void> {
    const pending = await read(KEYS.pending, pendingSchema, []);
    const others = pending.filter(
      (item) => !(item.kind === report.kind && item.orderId === report.orderId),
    );
    await platform.writeLocal(KEYS.pending, [...others, report]);
  }

  async function sendReport(report: PendingReport): Promise<Responses['report_offer']> {
    const held = await token();
    if (held === null) return { state: 'refused', problem: NOT_PAIRED };
    const answer =
      report.kind === 'offer'
        ? await api.reportOffer(held, report.orderId, report.body)
        : await api.reportOfferCancelled(held, report.orderId);
    if (answer.ok) return { state: answer.value.outcome };
    if (answer.failure.kind === 'unreachable') {
      await queue(report);
      return { state: 'queued' };
    }
    return { state: 'refused', problem: await noteFailure(answer.failure) };
  }

  /** Reports Floatline could not be reached for, sent again. Each is safe to repeat. */
  async function retryPending(): Promise<void> {
    const pending = await read(KEYS.pending, pendingSchema, []);
    if (pending.length === 0) return;
    await platform.writeLocal(KEYS.pending, []);
    for (const report of pending) await sendReport(report);
  }

  const steamOrigin = options.steamOrigin ?? 'https://steamcommunity.com';
  const steamLogin = options.steamLoginOrigin ?? 'https://login.steampowered.com';
  const steam = options.steam ?? UNREACHABLE_STEAM;
  const trading = createTrading({
    api,
    steam,
    storage: platform,
    token,
    report: sendReport,
    noteFailure,
    now: options.now ?? (() => new Date()),
    wait,
    watch: options.watch ?? null,
  });

  const sight = createSteamSight({
    api,
    cookies: steam.cookies,
    storage: platform,
    openBehind: (url) => platform.openTabBehind(url),
    closeBehind: (tabId) => platform.closeTabBehind(tabId),
    renewalPage: `${steamOrigin}${STEAM_SIGN_IN_PATH}`,
    aheadPage: `${steamLogin}${STEAM_RENEW_PATH}?redir=${encodeURIComponent(`${steamOrigin}/my/tradeoffers`)}`,
    noteFailure,
    now: options.now ?? (() => new Date()),
    chance: options.chance ?? Math.random,
  });

  async function alreadyConnected(): Promise<Responses['pair']> {
    const data = await popupData();
    const connectedTo = data.ok ? data.popup.seller.displayName : null;
    return {
      paired: false,
      reason: 'already_connected',
      connectedTo,
      problem: {
        message:
          connectedTo === null
            ? 'This extension is connected to a Floatline account already. Disconnect it in the extension first.'
            : `This extension is connected to ${connectedTo} already. Disconnect it in the extension first.`,
        retry: false,
      },
    };
  }

  async function pair(code: string, replace: boolean): Promise<Responses['pair']> {
    const before = await token();
    if (before !== null && !replace) return alreadyConnected();
    // A pairing ends the browser that sends now, so one that could send nothing uses no code: with no
    // one signed in to Steam here it is not asked for, and another account than the seller's Floatline
    // refuses.
    const { account: here } = await steam.cookies();
    if (here.state !== 'signed_in') {
      return { paired: false, reason: 'steam_signed_out', problem: SIGN_IN_TO_STEAM };
    }
    const answer = await api.pair({
      code,
      browser: platform.browserName(),
      steamId: here.steamId,
    });
    if (!answer.ok) {
      return {
        paired: false,
        reason: pairFailureOf(answer.failure),
        problem: problemOf(answer.failure),
      };
    }
    // Looked at again before writing: a token that appeared meanwhile is never overwritten, and
    // the one just made is ended at once.
    const now = await token();
    if (now !== before) {
      await api.disconnect(answer.value.token);
      return alreadyConnected();
    }
    // The new token replaces the old one only now that the exchange succeeded; the old one is
    // then ended on Floatline's side.
    await platform.writeToken(answer.value.token);
    await platform.writeLocal(KEYS.known, {});
    await platform.writeSession(KEYS.followedFor, []);
    await trading.forgetOpenOffers();
    await connectionChanged();
    if (before !== null && before !== answer.value.token) {
      const ended = await api.disconnect(before);
      if (!ended.ok && !(ended.failure.kind === 'refused' && ended.failure.status === 401)) {
        await platform.writeLocal(KEYS.disconnectUnconfirmed, true);
      }
    }
    // Its work, if there is any, is the next poll's: the site waits for this answer.
    await lookAtFloatline();
    return { paired: true, tokenId: answer.value.tokenId };
  }

  async function handle<R extends Request>(
    request: R,
    sender: Sender,
  ): Promise<Responses[R['kind']]>;
  async function handle(request: Request, sender: Sender): Promise<Responses[Request['kind']]> {
    if (sender.from === 'steam_page' && !STEAM_PAGE_REQUESTS.has(request.kind)) {
      throw new Error(`A Steam page may not ask for ${request.kind}`);
    }
    if (sender.from === 'site' && !SITE_REQUESTS.has(request.kind)) {
      throw new Error(`The site may not ask for ${request.kind}`);
    }
    switch (request.kind) {
      case 'popup': {
        const current = await settings();
        if ((await token()) === null)
          return {
            paired: false,
            settings: current,
            siteOrigin,
            disconnectUnconfirmed: await unconfirmed(),
          };
        const data = await popupData();
        if (!data.ok) {
          const stillPaired = (await token()) !== null;
          return stillPaired
            ? {
                paired: true,
                settings: current,
                siteOrigin,
                popup: null,
                problem: data.problem,
                alert: null,
                steam: await trading.account(),
                follow: await trading.views(),
                askSeller: [],
                tried: [],
                sentHere: [],
                renewing: await sight.renewing(),
                browser: platform.browserName(),
              }
            : {
                paired: false,
                settings: current,
                siteOrigin,
                disconnectUnconfirmed: await unconfirmed(),
              };
        }
        await takeNotice(data.popup);
        const askSeller = await trading.toAskSeller();
        const tried = await trading.triedBefore();
        // A sale tried already is not news.
        const known = new Set([...(await read(KEYS.seen, seenSchema, [])), ...tried]);
        const alert =
          data.popup.sales
            .filter((sale) => sale.state.state === 'to_send' && !known.has(sale.orderId))
            .sort((a, b) => b.placedAt.localeCompare(a.placedAt))[0] ?? null;
        return {
          paired: true,
          settings: current,
          siteOrigin,
          popup: data.popup,
          problem: null,
          alert,
          steam: await trading.accountNow(data.popup.seller.steamId),
          follow: await trading.views(),
          askSeller,
          tried,
          sentHere: await trading.sentHere(),
          renewing: await sight.renewing(),
          browser: platform.browserName(),
        };
      }
      case 'pair': {
        if (pairingUnderWay) {
          return {
            paired: false,
            reason: 'failed',
            problem: {
              message: 'Another pairing is under way. Try again in a moment.',
              retry: true,
            },
          };
        }
        pairingUnderWay = true;
        try {
          return await pair(request.code, request.replace);
        } finally {
          pairingUnderWay = false;
        }
      }
      case 'disconnect': {
        const held = await token();
        const ended = held === null ? null : await api.disconnect(held);
        // A token Floatline no longer takes is ended already.
        const confirmed =
          ended === null ||
          ended.ok ||
          (ended.failure.kind === 'refused' && ended.failure.status === 401);
        await platform.removeToken();
        await sight.forget();
        await platform.writeLocal(KEYS.known, {});
        await platform.writeLocal(KEYS.disconnectUnconfirmed, !confirmed);
        await connectionChanged();
        await forgetBadge();
        return { confirmed };
      }
      case 'settings': {
        await platform.writeLocal(KEYS.settings, request.settings);
        return { done: true };
      }
      case 'alert_seen':
        await markSeen(request.orderId);
        return { done: true };
      case 'open_sale':
        return openSale(request.orderId);
      case 'none_there':
        await trading.takeSellersWord(request.orderId);
        return openSale(request.orderId);
      case 'trade_page_sale': {
        if (sender.from !== 'steam_page' || !isNewTradeOfferPage(sender.url))
          return { sale: null, notNow: null };
        const list = await salesToSend();
        if (!list.ok) return { sale: null, notNow: null };
        const tabs = await read(KEYS.tabSales, tabSalesSchema, {}, true);
        const opened = sender.tabId === null ? undefined : tabs[String(sender.tabId)];
        // Only a sale whose link is a true Steam trade link, to its own buyer, gets a panel.
        const sales = list.sales.filter(
          (sale) => steamTradeLink(sale.buyerTradeUrl)?.partnerAccountId === sale.partnerAccountId,
        );
        const byTab = sales.find(
          (sale) => sale.orderId === opened && sameTradeLink(sale.buyerTradeUrl, sender.url),
        );
        if (byTab !== undefined)
          return { sale: byTab, notNow: await trading.notByHand(byTab.orderId) };
        // Opened by hand from the buyer's link: only when exactly one sale goes to that link.
        const byLink = sales.filter((sale) => sameTradeLink(sale.buyerTradeUrl, sender.url));
        const only = byLink.length === 1 ? (byLink[0] ?? null) : null;
        return { sale: only, notNow: only === null ? null : await trading.notByHand(only.orderId) };
      }
      case 'by_hand_start': {
        const list = await salesToSend();
        if (!list.ok) return { state: 'not_now', problem: list.problem, fallback: null };
        const sale = list.sales.find(
          (item) =>
            item.orderId === request.orderId &&
            sender.from === 'steam_page' &&
            isNewTradeOfferPage(sender.url) &&
            sameTradeLink(item.buyerTradeUrl, sender.url),
        );
        if (sale === undefined) {
          // Most likely this worker sent its offer since the page was opened.
          const maybeOut = await trading.notByHand(request.orderId);
          return maybeOut === null
            ? {
                state: 'not_now',
                problem: refusalProblem('sale_not_awaiting_offer'),
                fallback: null,
              }
            : { state: 'not_now', problem: maybeOut, fallback: 'sent_offers' };
        }
        // The seller is at it: the popup shows where the sale stands, not that it is new.
        await markSeen(sale.orderId);
        return trading.startByHand(sale);
      }
      case 'by_hand_end':
        await trading.endByHand(request.orderId, request.startedAt, request.end);
        return { done: true };
      case 'report_offer': {
        const list = await salesToSend();
        if (!list.ok) return { state: 'refused', problem: list.problem };
        const sale = list.sales.find((item) => item.orderId === request.orderId);
        if (sale === undefined) {
          return {
            state: 'refused',
            problem: refusalProblem('sale_not_awaiting_offer'),
          };
        }
        // The page checked the offer before Steam sent it; this is the same promise, kept twice.
        const sameCopy =
          request.body.assetIds.length === 1 && request.body.assetIds[0] === sale.assetIds[0];
        if (request.body.partnerAccountId !== sale.partnerAccountId || !sameCopy) {
          return {
            state: 'refused',
            problem: {
              message: 'The offer does not match the sale, so it was not reported.',
              retry: false,
            },
          };
        }
        return sendReport({ kind: 'offer', orderId: request.orderId, body: request.body });
      }
      case 'sent_offers_page': {
        const data = await popupData();
        if (!data.ok) return { cancel: [], awaitingConfirmation: [] };
        const cancel = data.popup.sales.flatMap((sale) =>
          sale.state.state === 'cancel_offer'
            ? [
                {
                  orderId: sale.orderId,
                  tradeOfferId: sale.state.tradeOfferId,
                  reference: sale.reference,
                  itemName: sale.item.name,
                },
              ]
            : [],
        );
        const awaitingConfirmation = data.popup.sales.flatMap((sale) =>
          sale.state.state === 'sent' && sale.state.confirmation === 'mobile'
            ? [{ tradeOfferId: sale.state.tradeOfferId, reference: sale.reference }]
            : [],
        );
        return { cancel, awaitingConfirmation };
      }
      case 'report_cancelled': {
        const data = await popupData();
        if (!data.ok) return { state: 'refused', problem: data.problem };
        const sale = data.popup.sales.find((item) => item.orderId === request.orderId);
        if (
          sale?.state.state !== 'cancel_offer' ||
          sale.state.tradeOfferId !== request.tradeOfferId
        ) {
          return {
            state: 'refused',
            problem: refusalProblem('offer_not_to_cancel'),
          };
        }
        return sendReport({ kind: 'cancelled', orderId: request.orderId });
      }
      case 'inventory_overlay': {
        if (!(await settings()).inventoryOverlay) return { state: 'off' };
        const held = await token();
        if (held === null) return { state: 'not_paired' };
        const answer = await api.inventory(held);
        if (!answer.ok) return { state: 'problem', problem: await noteFailure(answer.failure) };
        return { state: 'answered', inventory: answer.value, siteOrigin };
      }
      case 'follow':
        await trading.followForPopup();
        await showBadge();
        return { done: true };
      case 'send_offer':
        return withBadge(trading.send(request.orderId));
      case 'by_hand_allowed':
        return { allowed: (await trading.notByHand(request.orderId)) === null };
      case 'cancel_offer':
        return withBadge(trading.cancel(request.orderId));
      case 'open_steam': {
        await platform.openTab(`${steamOrigin}${STEAM_SIGN_IN_PATH}`);
        await trading.steamOpened();
        return { done: true };
      }
    }
  }

  /** Reports waiting to go, the badge and notifications, and Steam's day token. The sales as Floatline has them, or null. */
  async function lookAtFloatline(): Promise<readonly SellerSale[] | null> {
    // Whatever Floatline answers, or if it does not: no page of Steam's stays open behind the seller's.
    if ((await token()) === null) {
      await sight.forget();
      return null;
    }
    await sight.tidy();
    await retryPending();
    const data = await popupData();
    if (!data.ok) return null;
    await takeNotice(data.popup);
    const pairing = await token();
    if (pairing === null) return null;
    const { seller, steam: said } = data.popup;
    const since = await sight.look({ pairing, sellerSteamId: seller.steamId, sight: said });
    if (since !== null) await noteForBadge({ ...data.popup, steam: since });
    await showBadge();
    return data.popup.sales;
  }

  /** Whether a sale has an offer to send or to cancel that the worker has not followed for yet. */
  async function hasNewWork(sales: readonly SellerSale[]): Promise<boolean> {
    const now = sales.flatMap(({ orderId, state: { state } }) =>
      state === 'to_send' || state === 'cancel_offer' ? [`${orderId} ${state}`] : [],
    );
    const before = await read(KEYS.followedFor, z.array(z.string()), [], true);
    await platform.writeSession(KEYS.followedFor, now);
    return now.some((work) => !before.includes(work));
  }

  let polling: Promise<void> | null = null;
  let pollAgain = false;
  const askedToPollAgain = () => pollAgain;

  /**
   * What the alarm runs, and the Floatline site's word: a look at Floatline; where a sale has just sold or is to be let go of,
   * the follow that sends or cancels its offer, once for each: what that could not do waits for the follows' own alarm; and
   * else a look at the offers that are out. One at a time: asked for meanwhile, it runs once more.
   */
  function poll(): Promise<void> {
    if (polling !== null) {
      pollAgain = true;
      return polling;
    }
    polling = (async () => {
      try {
        do {
          pollAgain = false;
          const sales = await lookAtFloatline();
          if (sales === null) continue;
          if (await hasNewWork(sales)) await follow();
          else void trading.watchOffers({ justRead: false });
        } while (askedToPollAgain());
      } finally {
        polling = null;
      }
    })();
    return polling;
  }

  let siteLookedAt = Number.NEGATIVE_INFINITY;
  let siteLookComing = false;

  /**
   * The Floatline site heard that something of the seller's changed. It says no more than that, and nothing it says is
   * believed: the worker polls, as it does by itself, at most once in `LOOK_GAP_MS`, and once more for what came meanwhile.
   */
  async function look(): Promise<void> {
    if (siteLookComing) return;
    siteLookComing = true;
    const early = siteLookedAt + LOOK_GAP_MS - Date.now();
    if (early > 0) await wait(early);
    siteLookedAt = Date.now();
    siteLookComing = false;
    await poll();
  }

  return { handle, poll, look, follow, steamSignedIn };
}

export type Service = ReturnType<typeof createService>;

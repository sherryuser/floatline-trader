/**
 * A fake Steam, for tests only: the pages a session may be read from, the new-offer page, the
 * send and cancel addresses of `steamcommunity.com`, and the reads of
 * `api.steampowered.com`, answered in Steam's shapes. Every id, name and token in it is made up.
 *
 * One handler, two ways in: `fakeSteamFetch` for unit tests, and two HTTP servers on 127.0.0.1 in
 * the end-to-end tests, which a test build of the extension names as Steam's hosts.
 */
import type { SteamAccess } from '../../src/background/trading.ts';
import { readSignInCookies } from '../../src/background/steam/answers.ts';
import { refererFor } from '../../src/background/steam/referer-rule.ts';
import { createSteamRequests } from '../../src/background/steam/web.ts';
import {
  STUB_ASSETS,
  STUB_BUYER_ACCOUNT_ID,
  STUB_BUYER_STEAM_ID,
  STUB_SELLER_STEAM_ID,
} from '../../src/api/stub.ts';

/** `sign_in`: where Steam renews an ended session, which the extension has no permission for. */
export type FakeSteamHost = 'community' | 'api' | 'sign_in';

export interface FakeSteamRequest {
  readonly host: FakeSteamHost;
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  /** Lower-case names. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: string | null;
}

export type FakeSteamAnswer =
  | {
      readonly status: number;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: string;
    }
  /** The connection drops before Steam's answer arrives. */
  | { readonly drop: true };

export interface RawItem {
  appid: number;
  contextid: string;
  assetid: string;
  classid: string;
  instanceid: string;
  amount: string;
  missing: boolean;
}

export interface RawOffer {
  tradeofferid: string;
  accountid_other: number;
  message: string;
  expiration_time: number;
  trade_offer_state: number;
  items_to_give?: RawItem[];
  items_to_receive?: RawItem[];
  is_our_offer: boolean;
  time_created: number;
  time_updated: number;
  tradeid?: string;
  from_real_time_trade: boolean;
  escrow_end_date: number;
  confirmation_method: number;
}

export interface RawTradeAsset {
  appid: number;
  contextid: string;
  assetid: string;
  amount: string;
  classid: string;
  instanceid: string;
  new_assetid?: string;
  new_contextid?: string;
}

export interface RawTrade {
  tradeid: string;
  steamid_other: string;
  time_init: number;
  time_settlement?: number;
  status: number;
  assets_given?: RawTradeAsset[];
  assets_received?: RawTradeAsset[];
  rollback_trade?: string;
}

/** Where a page or the browser may hold the access token. */
export type TokenPlace = 'cookie' | 'home' | 'trade_history' | 'profile_edit';

export interface FakeSteamWorld {
  /** The SteamID signed in to this browser's Steam, or null when signed out. */
  signedIn: string | null;
  /** The token Steam's API takes: the signed-in account's. */
  accessToken: string;
  /** Where the token is found. As Steam has it since 2026-11-24: in its cookie alone. */
  tokenAt: Set<TokenPlace>;
  /** Steam's sign-in host, while the session has ended: every page sends the browser there. */
  endedAt: string | null;
  /** What each place holds instead of the token Steam's API takes. */
  staleTokens: Map<TokenPlace, string>;
  readonly sessionId: string;
  offers: RawOffer[];
  trades: RawTrade[];
  holdDays: { mine: number; theirs: number };
  /**
   * How the next sends go: made and answered, refused over Steam's limit, answered with an error
   * that says nothing of the offer (`error`: not made; `made_with_error`: made all the same), made
   * with the answer lost, or made twice and answered with the first (the browser repeating a POST
   * whose connection dropped).
   */
  send: 'ok' | 'refuse' | 'error' | 'made_with_error' | 'lose' | 'twice';
  /** Steam's `/my/…` pages send on to the account's own address, as the real ones do. */
  myPagesRedirect: boolean;
  /** Paths whose next request is dropped on the way, once for each time they are named here. */
  drops: string[];
  /** Told of each request before it is answered: what a slow answer lets happen meanwhile. */
  whenAsked: ((path: string) => void) | null;
  /** Answers what this Steam has no answer to: an address only one test asks. */
  also: ((request: FakeSteamRequest) => FakeSteamAnswer | null) | null;
  /** Steam's answers come without their `Date` header. */
  noClock: boolean;
  /** While set, Steam takes a send and answers it only when this is done. */
  holdSend: Promise<void> | null;
  cancel: 'ok' | 'refuse';
  /** Offers whose cancel Steam refuses, whatever `cancel` says. */
  refuseCancelOf: Set<string>;
  /** Offers whose cancel Steam answers as done but does not do. */
  cancelDoesNothingTo: Set<string>;
  /** Steam's API answers every token so (403), or the read of sent offers alone (404: it is gone). */
  apiRefuses: 403 | null;
  offersAnswer: 404 | null;
  /** The read of sent offers fails as Steam says a failure: 200, an empty answer, this `x-eresult`. */
  offersFailWith: number | null;
  /** After any cancel, the reads of sent offers fail. */
  readsFailAfterCancel: boolean;
  cancels: number;
  /** Paths (on either host) Steam answers with a redirect to this address instead. */
  redirects: Map<string, string>;
  readonly requests: FakeSteamRequest[];
  /** How often the API refused a token. */
  refusals: number;
  nextOfferId: number;
  now: () => Date;
}

/**
 * A token of Steam's shape, made up: three parts, the first written with spaces as Steam writes
 * it, so that it begins `eyA` and not `eyJ`.
 */
export function fakeToken(
  steamId: string,
  claims: {
    readonly aud?: readonly string[];
    readonly iat?: number;
    readonly exp?: number;
    readonly jti?: string;
  } = {},
): string {
  const part = (text: string) => Buffer.from(text).toString('base64url');
  const payload = {
    iss: 'made-up-for-tests',
    sub: steamId,
    aud: claims.aud ?? ['web:community'],
    iat: claims.iat ?? 1_795_000_000,
    exp: claims.exp ?? 4_000_000_000,
    jti: claims.jti ?? 'made-up',
  };
  return `${part('{ "typ": "JWT", "alg": "EdDSA" }')}.${part(JSON.stringify(payload))}.${part('not a real signature')}`;
}

export const FAKE_ACCESS_TOKEN = fakeToken(STUB_SELLER_STEAM_ID);
export const FAKE_SESSION_ID = 'feedfacefeedfacefeedface';
export const FAKE_COOKIE = `steamLoginSecure=${STUB_SELLER_STEAM_ID}%7C%7C${FAKE_ACCESS_TOKEN}`;

/** Someone else, to whom the seller also trades: never to be reported. */
export const OTHER_ACCOUNT_ID = 4_294_500_004;
export const OTHER_STEAM_ID = '76561202254765732';

const STEAM_BASE = 76_561_197_960_265_728n;

function seconds(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

function item(assetid: string, contextid = '2'): RawItem {
  return {
    appid: 730,
    contextid,
    assetid,
    classid: '310776560',
    instanceid: '302028390',
    amount: '1',
    missing: false,
  };
}

function tradeAsset(assetid: string, newAssetId: string | null): RawTradeAsset {
  return {
    appid: 730,
    contextid: '2',
    assetid,
    amount: '1',
    classid: '310776560',
    instanceid: '302028390',
    ...(newAssetId === null ? {} : { new_assetid: newAssetId, new_contextid: '2' }),
  };
}

/**
 * The seller's Steam as the stub API's sales see it: the sale sent waits for the seller's
 * confirmation, the sale told to cancel has an open offer, the sale in protection was traded and
 * then undone; and offers and trades that concern no sale, which must never be reported.
 */
export function createFakeSteam(now: Date): FakeSteamWorld {
  const at = (minutesAgo: number) => seconds(now) - minutesAgo * 60;
  return {
    signedIn: STUB_SELLER_STEAM_ID,
    accessToken: FAKE_ACCESS_TOKEN,
    tokenAt: new Set(['cookie']),
    staleTokens: new Map(),
    endedAt: null,
    sessionId: FAKE_SESSION_ID,
    offers: [
      {
        tradeofferid: '7300000001',
        accountid_other: STUB_BUYER_ACCOUNT_ID,
        message: 'Floatline sale FL-3HX8PN',
        expiration_time: at(-20_000),
        trade_offer_state: 9,
        items_to_give: [item('41000000059')],
        is_our_offer: true,
        time_created: at(23),
        time_updated: at(23),
        from_real_time_trade: false,
        escrow_end_date: 0,
        confirmation_method: 2,
      },
      {
        tradeofferid: '7300000002',
        accountid_other: STUB_BUYER_ACCOUNT_ID,
        message: 'Floatline sale FL-Q5WD2R',
        expiration_time: at(-18_000),
        trade_offer_state: 2,
        items_to_give: [item('41000000067')],
        is_our_offer: true,
        time_created: at(1_800),
        time_updated: at(1_790),
        from_real_time_trade: false,
        escrow_end_date: 0,
        confirmation_method: 0,
      },
      // To someone else, of another item: none of Floatline's business.
      {
        tradeofferid: '7300000077',
        accountid_other: OTHER_ACCOUNT_ID,
        message: 'a private trade',
        expiration_time: at(-20_000),
        trade_offer_state: 2,
        items_to_give: [item(STUB_ASSETS.other)],
        items_to_receive: [item('42000000999')],
        is_our_offer: true,
        time_created: at(60),
        time_updated: at(60),
        from_real_time_trade: false,
        escrow_end_date: 0,
        confirmation_method: 0,
      },
      // To the buyer, but of no sold item: not reported either.
      {
        tradeofferid: '7300000078',
        accountid_other: STUB_BUYER_ACCOUNT_ID,
        message: '',
        expiration_time: at(-20_000),
        trade_offer_state: 7,
        items_to_give: [item(STUB_ASSETS.plain)],
        is_our_offer: true,
        time_created: at(90),
        time_updated: at(80),
        from_real_time_trade: false,
        escrow_end_date: 0,
        confirmation_method: 0,
      },
    ],
    trades: [
      // The protection sale's trade, undone by trade protection (status 12) ...
      {
        tradeid: '5100000001',
        steamid_other: STUB_BUYER_STEAM_ID,
        time_init: at(1_500),
        time_settlement: at(1_500) + 604_800,
        status: 12,
        assets_given: [tradeAsset('41000000075', '43000000075')],
      },
      // ... and the trade that undid it, which gave the copy back under a new id.
      {
        tradeid: '5100000004',
        steamid_other: STUB_BUYER_STEAM_ID,
        time_init: at(200),
        status: 3,
        assets_received: [tradeAsset('43000000075', '44000000075')],
        rollback_trade: '5100000001',
      },
      // With someone else: not reported.
      {
        tradeid: '5100000002',
        steamid_other: OTHER_STEAM_ID,
        time_init: at(300),
        status: 3,
        assets_given: [tradeAsset(STUB_ASSETS.listed, '43000000033')],
        assets_received: [tradeAsset('42000000888', '43000000888')],
      },
      // With the buyer, of no sold item: not reported.
      {
        tradeid: '5100000005',
        steamid_other: STUB_BUYER_STEAM_ID,
        time_init: at(400),
        status: 3,
        assets_given: [tradeAsset(STUB_ASSETS.plain, '43000000041')],
      },
    ],
    holdDays: { mine: 0, theirs: 0 },
    send: 'ok',
    whenAsked: null,
    also: null,
    noClock: false,
    holdSend: null,
    myPagesRedirect: false,
    drops: [],
    cancel: 'ok',
    refuseCancelOf: new Set(),
    cancelDoesNothingTo: new Set(),
    apiRefuses: null,
    offersAnswer: null,
    offersFailWith: null,
    readsFailAfterCancel: false,
    cancels: 0,
    redirects: new Map(),
    requests: [],
    refusals: 0,
    nextOfferId: 7_300_000_100,
    now: () => now,
  };
}

export function html(body: string): FakeSteamAnswer {
  return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body };
}

export function json(status: number, value: unknown): FakeSteamAnswer {
  return {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(value),
  };
}

/** An answer of the Web API's, with Steam's word for how it went (`x-eresult`). */
export function apiAnswer(value: unknown, eresult = 1): FakeSteamAnswer {
  const answer = json(200, value);
  return 'drop' in answer
    ? answer
    : { ...answer, headers: { ...answer.headers, 'x-eresult': String(eresult) } };
}

function tokenIn(world: FakeSteamWorld, place: TokenPlace): string | null {
  if (world.signedIn === null || !world.tokenAt.has(place)) return null;
  return world.staleTokens.get(place) ?? world.accessToken;
}

/**
 * The session's token ends, as it does after a day: the cookie keeps the old one, Steam's API takes
 * only the next, and Steam's pages send the browser through its sign-in host, which renews it.
 */
export function endSession(world: FakeSteamWorld, signInHost: string): void {
  world.staleTokens.set('cookie', world.accessToken);
  world.accessToken = fakeToken(world.signedIn ?? '', { jti: 'the next day' });
  world.endedAt = signInHost;
}

/** Another account signs in to this browser's Steam. */
export function signInAs(world: FakeSteamWorld, steamId: string): void {
  world.signedIn = steamId;
  world.accessToken = fakeToken(steamId);
}

/** A page of the signed-in account, holding the token where the world says it does. */
function signInPage(world: FakeSteamWorld, place: TokenPlace): string {
  const signedIn = world.signedIn;
  const token = tokenIn(world, place);
  return `<!doctype html><html lang="en"><head><title>Steam Community</title></head><body>
<div id="application_config" data-config="{}" ${
    token === null ? '' : `data-loyalty_webapi_token="&quot;${token}&quot;"`
  }></div>
<p>g_steamID = &quot;76561202254765733&quot; g_sessionID = &quot;0123456789abcdef&quot;</p>
<script>
  g_sessionID = "${world.sessionId}";
  g_steamID = ${signedIn === null ? 'false' : `"${signedIn}"`};
</script>
</body></html>`;
}

/** Steam's own cookies of `steamcommunity.com`, as the browser holds them. */
export function fakeSteamCookies(world: FakeSteamWorld) {
  return () => {
    const token = tokenIn(world, 'cookie');
    return Promise.resolve(
      readSignInCookies(
        world.signedIn === null || token === null ? null : `${world.signedIn}%7C%7C${token}`,
        world.signedIn === null ? null : world.sessionId,
      ),
    );
  };
}

function newOfferPage(world: FakeSteamWorld, partner: string): string {
  const partnerSteamId = String(STEAM_BASE + BigInt(partner));
  return `<!doctype html><html lang="en"><body>
<script>
  g_sessionID = "${world.sessionId}";
  g_steamID = "${world.signedIn ?? ''}";
  var g_ulTradePartnerSteamID = '${partnerSteamId}';
  var g_daysMyEscrow = ${String(world.holdDays.mine)};
  var g_daysTheirEscrow = ${String(world.holdDays.theirs)};
</script></body></html>`;
}

function form(body: string | null): URLSearchParams {
  return new URLSearchParams(body ?? '');
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

function assetsOf(side: unknown): RawItem[] {
  const assets = field(side, 'assets');
  if (!Array.isArray(assets)) return [];
  return assets.map((asset: unknown) =>
    item(String(field(asset, 'assetid')), String(field(asset, 'contextid'))),
  );
}

/**
 * Whether an offer comes from Steam's new-offer page for the account it goes to: Steam answers 403
 * to any other.
 */
function fromItsOfferPage(request: FakeSteamRequest, partner: string): boolean {
  const referer = request.headers.referer;
  if (referer === undefined || !/^[0-9]+$/.test(partner)) return false;
  const page = new URL(referer);
  return (
    page.pathname === '/tradeoffer/new/' &&
    page.searchParams.get('partner') === String(BigInt(partner) - STEAM_BASE)
  );
}

function send(world: FakeSteamWorld, request: FakeSteamRequest): FakeSteamAnswer {
  const body = form(request.body);
  if (!fromItsOfferPage(request, body.get('partner') ?? '')) {
    return { status: 403, headers: { 'content-type': 'text/html' }, body: '<html></html>' };
  }
  if (world.signedIn === null || body.get('sessionid') !== world.sessionId) {
    return json(401, { strError: 'You are not signed in.' });
  }
  if (world.send === 'refuse') {
    return json(500, {
      strError:
        'You have sent too many trade offers, or have too many outstanding trade offers with Player Two. Please cancel some before sending more.',
    });
  }
  const failed = json(500, {
    strError: 'There was an error sending your trade offer.  Please try again later. (16)',
  });
  if (world.send === 'error') return failed;
  let offer: unknown;
  try {
    offer = JSON.parse(body.get('json_tradeoffer') ?? '');
  } catch {
    return json(400, { strError: 'Bad offer.' });
  }
  const partner = body.get('partner') ?? '';
  const id = String(world.nextOfferId);
  world.nextOfferId += 1;
  const created = seconds(world.now());
  const made = () => ({
    tradeofferid: id,
    accountid_other: Number(BigInt(partner) - STEAM_BASE),
    message: body.get('tradeoffermessage') ?? '',
    expiration_time: created + 14 * 86_400,
    trade_offer_state: 9,
    items_to_give: assetsOf(field(offer, 'me')),
    items_to_receive: assetsOf(field(offer, 'them')),
    is_our_offer: true,
    time_created: created,
    time_updated: created,
    from_real_time_trade: false,
    escrow_end_date: 0,
    confirmation_method: 2,
  });
  world.offers.push(made());
  if (world.send === 'twice') {
    const second = String(world.nextOfferId);
    world.nextOfferId += 1;
    world.offers.push({ ...made(), tradeofferid: second });
  }
  if (world.send === 'lose') return { drop: true };
  if (world.send === 'made_with_error') return failed;
  return json(200, { tradeofferid: id, needs_mobile_confirmation: true, email_domain: '' });
}

function cancel(world: FakeSteamWorld, request: FakeSteamRequest, id: string): FakeSteamAnswer {
  // A browser says where a form comes from; the extension's own address is refused.
  if (request.headers.origin?.startsWith('chrome-extension:') === true) {
    return { status: 403, headers: { 'content-type': 'text/html' }, body: '<html></html>' };
  }
  if (world.signedIn === null || form(request.body).get('sessionid') !== world.sessionId) {
    return json(401, { strError: 'You are not signed in.' });
  }
  if (world.cancel === 'refuse' || world.refuseCancelOf.has(id)) {
    return json(500, { strError: 'The offer could not be cancelled.' });
  }
  const offer = world.offers.find((entry) => entry.tradeofferid === id);
  if (offer === undefined) return json(500, { strError: 'No such offer.' });
  world.cancels += 1;
  if (world.cancelDoesNothingTo.has(id)) return json(200, { tradeofferid: id });
  offer.trade_offer_state = 6;
  offer.time_updated = seconds(world.now());
  return json(200, { tradeofferid: id });
}

function tradeHistory(world: FakeSteamWorld, query: Readonly<Record<string, string>>) {
  const newestFirst = [...world.trades].sort(
    (a, b) => b.time_init - a.time_init || b.tradeid.localeCompare(a.tradeid),
  );
  const max = Number(query.max_trades ?? '100');
  let start = 0;
  if (query.start_after_tradeid !== undefined) {
    start = newestFirst.findIndex((trade) => trade.tradeid === query.start_after_tradeid) + 1;
  }
  const page = newestFirst
    .slice(start, start + max)
    .filter((trade) => query.include_failed === 'true' || trade.status !== 4);
  return apiAnswer({ response: { more: start + max < newestFirst.length, trades: page } });
}

export function handleFakeSteam(world: FakeSteamWorld, request: FakeSteamRequest): FakeSteamAnswer {
  world.whenAsked?.(request.path);
  const answer = answerFakeSteam(world, request);
  // Steam's own clock on every answer, as a real server's `Date` header gives it.
  return 'drop' in answer || world.noClock
    ? answer
    : { ...answer, headers: { ...answer.headers, date: world.now().toUTCString() } };
}

function answerFakeSteam(world: FakeSteamWorld, request: FakeSteamRequest): FakeSteamAnswer {
  world.requests.push(request);
  // A test build's sign-in host, for a session renewed ahead of its end, is the community's own.
  if (request.host === 'sign_in' || request.path === '/jwt/refresh') {
    // It knows the browser, and sends it on to the community's own address that sets the cookie.
    const back = new URL(request.query.redir ?? '');
    return {
      status: 302,
      headers: { location: `${back.origin}/login/settoken?redir=${encodeURIComponent(back.href)}` },
      body: '',
    };
  }
  if (request.host === 'community' && request.path === '/login/settoken') {
    world.endedAt = null;
    world.staleTokens.clear();
    const cookie = `steamLoginSecure=${world.signedIn ?? ''}%7C%7C${world.accessToken}; Path=/; HttpOnly`;
    return {
      status: 302,
      headers: { location: request.query.redir ?? '/', 'set-cookie': cookie },
      body: '',
    };
  }
  if (world.endedAt !== null && request.host === 'community' && request.method === 'GET') {
    const back = `http://${request.headers.host ?? 'steamcommunity.example'}${request.path}`;
    const location = `${world.endedAt}/jwt/refresh?redir=${encodeURIComponent(back)}`;
    return { status: 302, headers: { location }, body: '' };
  }
  const elsewhere = world.redirects.get(request.path);
  // What the other address serves looks like a signed-in Steam page: it must never be read.
  if (elsewhere !== undefined) {
    return { status: 302, headers: { location: elsewhere }, body: signInPage(world, 'home') };
  }
  if (request.host === 'community') {
    if (world.myPagesRedirect && request.path.startsWith('/my/')) {
      const location = `https://steamcommunity.com/id/someone/${request.path.slice('/my/'.length)}`;
      return { status: 302, headers: { location }, body: '' };
    }
    if (request.path.startsWith('/id/someone/')) {
      const own = { ...request, path: `/my/${request.path.slice('/id/someone/'.length)}` };
      world.requests.pop();
      return answerFakeSteam({ ...world, myPagesRedirect: false }, own);
    }
    if (request.method === 'GET' && request.path === '/') return html(signInPage(world, 'home'));
    if (request.method === 'GET' && request.path === '/login/home/') {
      return html(signInPage(world, 'home'));
    }
    if (request.method === 'GET' && request.path === '/my/tradehistory/') {
      return html(signInPage(world, 'trade_history'));
    }
    if (request.method === 'GET' && request.path === '/my/edit/info') {
      return html(signInPage(world, 'profile_edit'));
    }
    if (request.method === 'GET' && request.path === '/tradeoffer/new/') {
      if (world.signedIn === null) return html('<html><body>Sign in</body></html>');
      return html(newOfferPage(world, request.query.partner ?? '0'));
    }
    if (request.method === 'POST' && request.path === '/tradeoffer/new/send') {
      return send(world, request);
    }
    const cancelPath = /^\/tradeoffer\/([0-9]+)\/cancel$/.exec(request.path);
    if (request.method === 'POST' && cancelPath !== null) {
      return cancel(world, request, cancelPath[1] ?? '');
    }
    return world.also?.(request) ?? { status: 404, headers: {}, body: '' };
  }
  if (world.apiRefuses !== null) return { status: world.apiRefuses, headers: {}, body: '' };
  if (request.query.access_token !== world.accessToken || world.signedIn === null) {
    world.refusals += 1;
    return { status: 401, headers: {}, body: '<html>Unauthorized</html>' };
  }
  if (request.method === 'GET' && request.path === '/IEconService/GetTradeOffers/v1/') {
    if (world.offersAnswer !== null) return { status: world.offersAnswer, headers: {}, body: '' };
    if (world.readsFailAfterCancel && world.cancels > 0) return json(500, {});
    if (world.offersFailWith !== null) return apiAnswer({ response: {} }, world.offersFailWith);
    return apiAnswer({
      response: {
        trade_offers_sent: request.query.get_sent_offers === 'true' ? world.offers : [],
        next_cursor: 0,
      },
    });
  }
  if (request.method === 'GET' && request.path === '/IEconService/GetTradeHistory/v1/') {
    return tradeHistory(world, request.query);
  }
  return world.also?.(request) ?? { status: 404, headers: {}, body: '' };
}

/** `fetch` answered by the fake Steam, as the worker would be: by host, with its own origin. */
export function fakeSteamFetch(
  world: FakeSteamWorld,
  origins: { readonly community: string; readonly api: string },
  /** The `Referer` the browser puts on the worker's send, by its header rule. */
  referer: () => string | null = () => null,
) {
  return async function ask(input: string, init: RequestInit): Promise<Response> {
    const url = new URL(input);
    const dropped = world.drops.indexOf(url.pathname);
    if (dropped !== -1) {
      world.drops.splice(dropped, 1);
      throw new TypeError('Failed to fetch');
    }
    const host: FakeSteamHost | null =
      url.origin === origins.community ? 'community' : url.origin === origins.api ? 'api' : null;
    if (host === null) throw new TypeError(`The fake Steam has no ${url.origin}`);
    const headers: Record<string, string | undefined> = {};
    new Headers(init.headers).forEach((value, name) => {
      headers[name] = value;
    });
    if (init.credentials === 'include') headers.cookie = FAKE_COOKIE;
    if (url.pathname === '/tradeoffer/new/send') headers.referer = referer() ?? undefined;
    const answer = handleFakeSteam(world, {
      host,
      method: init.method ?? 'GET',
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers,
      body: typeof init.body === 'string' ? init.body : null,
    });
    await (url.pathname === '/tradeoffer/new/send' ? world.holdSend : null);
    if ('drop' in answer) throw new TypeError('Failed to fetch');
    const location = answer.headers.location;
    if (answer.status === 302 && location !== undefined) {
      // As a browser does it: not followed, the answer says only that there was a redirect; and
      // followed to a host the extension has no permission for, it is stopped and nothing is said.
      if (init.redirect === 'follow') {
        if (new URL(location, input).origin === url.origin) return ask(location, init);
        throw new TypeError('Failed to fetch');
      }
      const unread = new Response(null, { status: 200 });
      Object.defineProperty(unread, 'type', { value: 'opaqueredirect' });
      Object.defineProperty(unread, 'status', { value: 0 });
      return unread;
    }
    return new Response(answer.body, { status: answer.status, headers: answer.headers });
  };
}

/** The same two cookies for a real browser, as Steam sets them on its community's host. */
export function fakeBrowserCookies(world: FakeSteamWorld) {
  if (world.signedIn === null) throw new Error('No one is signed in to the fake Steam');
  const cookie = (name: string, value: string, httpOnly: boolean) => ({
    name,
    value,
    domain: '127.0.0.1',
    path: '/',
    httpOnly,
    secure: false,
    sameSite: 'Lax' as const,
  });
  return [
    cookie('steamLoginSecure', `${world.signedIn}%7C%7C${world.accessToken}`, true),
    cookie('sessionid', world.sessionId, false),
  ];
}

/** The fake Steam as the worker's service takes it: its requests, header rule and cookies. */
export function fakeSteamAccess(
  world: FakeSteamWorld,
  origins: { readonly community: string; readonly api: string },
  /** `refused`: the browser does not take the header rule; `lost`: it says it did, and did not. */
  headerRule: 'taken' | 'refused' | 'lost' = 'taken',
): SteamAccess {
  let referer: string | null = null;
  const withReferer = refererFor({
    set: (address) => {
      if (headerRule !== 'refused') referer = headerRule === 'lost' ? null : address;
      return Promise.resolve(headerRule !== 'refused');
    },
    clear: () => {
      referer = null;
      return Promise.resolve();
    },
  });
  return {
    requests: (seen) =>
      createSteamRequests(origins, {
        fetch: fakeSteamFetch(world, origins, () => referer),
        withReferer,
        seen,
      }),
    cookies: fakeSteamCookies(world),
  };
}

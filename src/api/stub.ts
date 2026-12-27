/**
 * A stand-in for Floatline's API, for tests only (it is never bundled into the extension). It
 * answers as the real API does where the extension's path depends on it: no CORS headers on any
 * answer, 404 to `OPTIONS` (there is no such route), 403 to a write without an `Origin` and to any `Origin` but the
 * extension's own, 401 `extension_unauthenticated` without a live token, 400 for a wrong pairing
 * code and 429 with `Retry-After` after ten of them. Its data are made up.
 *
 * One handler, two ways in: `stubFetch` for unit tests, and an HTTP server in the end-to-end
 * tests (`e2e/support/harness.ts`), which the real browser's service worker calls.
 */
import {
  extensionObservationsBodySchema,
  extensionPairBodySchema,
  extensionSteamSignInBodySchema,
  reportOfferBodySchema,
} from '../contract.ts';
import type {
  ExtensionInventoryResponse,
  ExtensionObservationsBody,
  ExtensionPopupResponse,
  ExtensionSaleToFollow,
  ExtensionSaleToSend,
  ExtensionSteamSignInBody,
  ReportOfferBody,
  SellerSale,
} from '../contract.ts';

export interface StubRequest {
  readonly method: string;
  readonly path: string;
  /** Lower-case names. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: string | null;
}

export interface StubAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface StubWorld {
  /** `chrome-extension://<id>`: the one origin the API takes. */
  readonly extensionOrigin: string;
  readonly pairingCodes: Set<string>;
  readonly tokens: Set<string>;
  popup: ExtensionPopupResponse;
  salesToSend: ExtensionSaleToSend[];
  inventory: ExtensionInventoryResponse;
  /** The SteamID Floatline knows the seller by. */
  sellerSteamId: string;
  salesToFollow: ExtensionSaleToFollow[];
  readonly observations: ExtensionObservationsBody[];
  /** Reports of observations taken before 429 `too_many_observations` (the API's: 20 in 10 min). */
  observationLimit: number;
  /** Reports refused for the limit. */
  observationsRefused: number;
  /** The `Retry-After` the limit answers, in seconds. */
  observationRetryAfter: number;
  readonly steamSignIns: ExtensionSteamSignInBody[];
  /** What Steam says of a token when the API asks it; the API's own checks are not here. */
  steamSaysOf: (token: string) => 'taken' | 'refused' | 'silent';
  readonly reports: { orderId: string; body: ReportOfferBody }[];
  readonly cancelled: string[];
  /** Every request as it arrived, for tests to look at. */
  readonly requests: StubRequest[];
  wrongCodes: number;
  /** While on, pairing answers 503 `pairing_busy` (the player held too long) and uses no code. */
  pairingBusy: boolean;
  now: () => Date;
}

const PREFIX = '/api/v1/extension/';
const MAX_WRONG_CODES = 10;

function json(status: number, value: unknown, headers: Record<string, string> = {}): StubAnswer {
  return {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
    body: JSON.stringify(value),
  };
}

function refuse(
  status: number,
  code: string,
  message: string,
  headers: Record<string, string> = {},
) {
  return json(status, { error: { code, message } }, headers);
}

function parseBody(body: string | null): unknown {
  if (body === null || body === '') return undefined;
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** A token as the API mints them: `flxe_` and 43 base64url characters. */
export function mintToken(seed: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let text = '';
  let value = seed * 7919 + 17;
  for (let index = 0; index < 43; index += 1) {
    value = (value * 1103515245 + 12345) % 2147483648;
    text += alphabet[value % alphabet.length] ?? 'A';
  }
  return `flxe_${text}`;
}

function sameAssets(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().every((id, index) => id === [...b].sort()[index]);
}

export function handleStubRequest(world: StubWorld, request: StubRequest): StubAnswer {
  world.requests.push(request);
  // There is no such route: the API answers no preflight, and no CORS header anywhere.
  if (request.method === 'OPTIONS') return refuse(404, 'not_found', 'Not found.');
  if (!request.path.startsWith(PREFIX)) return refuse(404, 'not_found', 'Not found.');
  const origin = request.headers.origin;
  if (origin !== undefined && origin !== world.extensionOrigin) {
    return refuse(403, 'forbidden', 'This origin may not call the extension routes.');
  }
  if (request.method !== 'GET' && origin === undefined) {
    return refuse(403, 'forbidden', 'A write needs the extension’s origin.');
  }
  const path = request.path.split('?')[0] ?? request.path;

  if (request.method === 'POST' && path === `${PREFIX}pair`) {
    if (world.wrongCodes >= MAX_WRONG_CODES) {
      return refuse(429, 'too_many_pairing_attempts', 'Too many codes.', { 'retry-after': '540' });
    }
    const body = extensionPairBodySchema.safeParse(parseBody(request.body));
    if (!body.success) return refuse(400, 'validation_failed', 'Not a valid request.');
    if (world.pairingBusy) {
      return refuse(
        503,
        'pairing_busy',
        'Floatline took too long to answer. Nothing changed; try again.',
      );
    }
    if (!world.pairingCodes.has(body.data.code)) {
      world.wrongCodes += 1;
      return refuse(400, 'pairing_code_not_valid', 'No such code.');
    }
    if (body.data.steamId !== undefined && body.data.steamId !== world.sellerSteamId) {
      return refuse(
        409,
        'steam_account_mismatch',
        `Steam in this browser is another account. Sign in to Steam as ${world.popup.seller.displayName ?? 'the seller'}, then connect again.`,
      );
    }
    world.pairingCodes.delete(body.data.code);
    const token = mintToken(world.requests.length);
    // One browser sends a seller's offers: a pairing ends the one before it.
    world.tokens.clear();
    world.tokens.add(token);
    return json(200, { tokenId: '7f0c2b1e-4d5a-4c3b-9a8e-1f2d3c4b5a69', token });
  }

  const authorization = request.headers.authorization ?? '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : '';
  if (!world.tokens.has(token)) {
    return refuse(401, 'extension_unauthenticated', 'Pair the extension again.');
  }

  if (request.method === 'POST' && path === `${PREFIX}disconnect`) {
    world.tokens.delete(token);
    return json(200, { tokenId: '7f0c2b1e-4d5a-4c3b-9a8e-1f2d3c4b5a69', outcome: 'revoked' });
  }
  if (request.method === 'GET' && path === `${PREFIX}popup`) return json(200, world.popup);
  if (request.method === 'GET' && path === `${PREFIX}sales/to-send`) {
    return json(200, { sales: world.salesToSend });
  }
  if (request.method === 'GET' && path === `${PREFIX}inventory`) return json(200, world.inventory);
  if (request.method === 'GET' && path === `${PREFIX}sales/to-follow`) {
    return json(200, { steamId: world.sellerSteamId, sales: world.salesToFollow });
  }
  if (request.method === 'POST' && path === `${PREFIX}observations`) {
    const body = extensionObservationsBodySchema.safeParse(parseBody(request.body));
    if (!body.success) return refuse(400, 'validation_failed', 'Not a valid request.');
    if (world.observations.length >= world.observationLimit) {
      world.observationsRefused += 1;
      return refuse(429, 'too_many_observations', 'Too many reports. Wait.', {
        'retry-after': String(world.observationRetryAfter),
      });
    }
    if (body.data.steamId !== world.sellerSteamId) {
      return refuse(409, 'steam_account_mismatch', 'That is not the seller’s Steam account.');
    }
    world.observations.push(body.data);
    return json(200, {
      kept: { offers: body.data.offers.length, trades: body.data.trades.length },
    });
  }

  if (request.method === 'PUT' && path === `${PREFIX}steam-sign-in`) {
    const body = extensionSteamSignInBodySchema.safeParse(parseBody(request.body));
    if (!body.success) return refuse(400, 'validation_failed', 'Not a valid request.');
    return steamSignIn(world, body.data);
  }

  const offer = /^\/api\/v1\/extension\/sales\/([0-9a-f-]{36})\/offer(\/cancelled)?$/.exec(path);
  if (request.method === 'POST' && offer !== null) {
    const orderId = offer[1] ?? '';
    if (offer[2] === '/cancelled') return reportCancelled(world, orderId);
    const body = reportOfferBodySchema.safeParse(parseBody(request.body));
    if (!body.success) return refuse(400, 'validation_failed', 'Not a valid request.');
    return reportOffer(world, orderId, body.data);
  }
  return refuse(404, 'not_found', 'Not found.');
}

function steamSignIn(world: StubWorld, body: ExtensionSteamSignInBody): StubAnswer {
  world.steamSignIns.push(body);
  const now = world.now();
  const since = now.toISOString();
  if (body.account === 'somebody_else') {
    world.popup = { ...world.popup, steam: { state: 'other_account', since, hidden: false } };
    return json(200, { steam: world.popup.steam });
  }
  switch (world.steamSaysOf(body.token)) {
    case 'silent':
      return refuse(503, 'steam_unavailable', 'Steam did not answer.');
    case 'refused':
      world.popup = { ...world.popup, steam: { state: 'refused', since, hidden: false } };
      return refuse(409, 'steam_token_refused', 'Steam did not take this sign-in.');
    case 'taken':
      world.popup = {
        ...world.popup,
        steam: { state: 'read', until: new Date(now.getTime() + 24 * 3_600_000).toISOString() },
      };
      return json(200, { steam: world.popup.steam });
  }
}

function reportOffer(world: StubWorld, orderId: string, body: ReportOfferBody): StubAnswer {
  const earlier = world.reports.find((report) => report.orderId === orderId);
  if (earlier !== undefined) {
    return earlier.body.tradeOfferId === body.tradeOfferId
      ? json(200, { orderId, outcome: 'replayed' })
      : refuse(409, 'sale_not_awaiting_offer', 'This sale is not waiting for an offer.');
  }
  const sale = world.salesToSend.find((item) => item.orderId === orderId);
  if (sale === undefined)
    return refuse(409, 'sale_not_awaiting_offer', 'This sale is not waiting for an offer.');
  if (sale.partnerAccountId !== body.partnerAccountId) {
    return refuse(409, 'offer_not_to_buyer', 'The offer is not to the buyer.');
  }
  if (!sameAssets(sale.assetIds, body.assetIds)) {
    return refuse(409, 'offer_without_copy', 'The offer does not give exactly the copy.');
  }
  world.reports.push({ orderId, body });
  world.salesToSend = world.salesToSend.filter((item) => item.orderId !== orderId);
  world.salesToFollow = world.salesToFollow.map((item) =>
    item.orderId === orderId
      ? {
          ...item,
          step: body.confirmation === 'mobile' ? 'confirm' : 'wait_for_buyer',
          buyerTradeUrl: null,
          offer: { tradeOfferId: body.tradeOfferId },
        }
      : item,
  );
  const now = world.now();
  world.popup = {
    ...world.popup,
    sales: world.popup.sales.map((item): SellerSale =>
      item.orderId === orderId
        ? {
            ...item,
            state: {
              state: 'sent',
              tradeOfferId: body.tradeOfferId,
              reportedAt: now.toISOString(),
              acceptBy: new Date(now.getTime() + 12 * 3_600_000).toISOString(),
              confirmation: body.confirmation ?? null,
            },
          }
        : item,
    ),
  };
  return json(200, { orderId, outcome: 'reported' });
}

function reportCancelled(world: StubWorld, orderId: string): StubAnswer {
  if (world.cancelled.includes(orderId)) return json(200, { orderId, outcome: 'replayed' });
  const sale = world.popup.sales.find((item) => item.orderId === orderId);
  if (sale?.state.state !== 'cancel_offer') {
    return refuse(409, 'offer_not_to_cancel', 'This sale is not waiting for a canceled offer.');
  }
  world.cancelled.push(orderId);
  world.salesToFollow = world.salesToFollow.map((item) =>
    item.orderId === orderId ? { ...item, step: 'watch' } : item,
  );
  return json(200, { orderId, outcome: 'reported' });
}

/** `fetch` answered by the stub, as the extension's service worker would be (its own origin). */
export function stubFetch(world: StubWorld, options: { readonly origin?: string | null } = {}) {
  return (input: string, init: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const headers: Record<string, string | undefined> = {};
    new Headers(init.headers).forEach((value, name) => {
      headers[name] = value;
    });
    const origin = options.origin === undefined ? world.extensionOrigin : options.origin;
    if (origin !== null) headers.origin = origin;
    const answer = handleStubRequest(world, {
      method: init.method ?? 'GET',
      path: `${url.pathname}${url.search}`,
      headers,
      body: typeof init.body === 'string' ? init.body : null,
    });
    return Promise.resolve(
      new Response(answer.body, { status: answer.status, headers: answer.headers }),
    );
  };
}

// The made-up seller, buyer and items the stub starts with.

/*
 * Accounts nobody has: a SteamID holds an account number of 4,294,967,295 at most, and these are just under it, far above
 * any Steam has given. Every made-up account of the tests is (`scripts/forbidden-content.ts` refuses the rest).
 */
export const STUB_BUYER_ACCOUNT_ID = 4_294_500_001;
/** The buyer's SteamID64: the base of individual accounts plus the account id. */
export const STUB_BUYER_STEAM_ID = '76561202254765729';
/** The seller's: account number 4,294,500,002. */
export const STUB_SELLER_STEAM_ID = '76561202254765730';
export const STUB_TRADE_URL = `https://steamcommunity.com/tradeoffer/new/?partner=${STUB_BUYER_ACCOUNT_ID}&token=Xq7Lm2Pe`;
export const STUB_PAIRING_CODE = 'K7M3PQ2W';
export const STUB_IMAGE_ORIGIN = 'https://images.floatline.test';

export const STUB_ORDERS = {
  toSend: '3b2c6f4a-91d7-4e0b-8c35-6a1f2e9d7b10',
  sent: '5d8e1a2b-3c4f-4a6b-9c7d-8e0f1a2b3c4d',
  cancel: '7a1b2c3d-4e5f-4a7b-8c9d-0e1f2a3b4c5d',
  protection: '9c0d1e2f-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
} as const;

export const STUB_ASSETS = {
  sold: '41000000017',
  other: '41000000025',
  listed: '41000000033',
  plain: '41000000041',
} as const;

const usd = (cents: number) => ({ amount: String(cents), currency: 'USD' as const });

function sale(
  orderId: string,
  reference: string,
  assetId: string,
  name: string,
  image: string,
  cents: number,
  fee: number,
  float: number,
  placedAt: Date,
  state: SellerSale['state'],
): SellerSale {
  return {
    orderId,
    reference,
    assetId,
    item: { name, rarity: 'covert', imageUrl: `${STUB_IMAGE_ORIGIN}/${image}.png` },
    marketHashName: `${name} (Factory New)`,
    float,
    wear: 'FN',
    paintSeed: 412,
    statTrak: false,
    souvenir: false,
    price: usd(cents),
    fee: usd(fee),
    feeBasisPoints: 250,
    payout: usd(cents - fee),
    placedAt: placedAt.toISOString(),
    state,
    followedOnSteam: true,
  };
}

export function createStubWorld(now: Date, extensionId: string): StubWorld {
  const hours = (count: number) => new Date(now.getTime() + count * 3_600_000);
  const toSend = sale(
    STUB_ORDERS.toSend,
    'FL-7K2M9Q',
    STUB_ASSETS.sold,
    'Bayonet | Tiger Tooth',
    'bayonet',
    48_295,
    1_207,
    0.031047,
    new Date(now.getTime() - 2 * 60_000),
    { state: 'to_send', sendBy: hours(11.7).toISOString(), buyerTradeUrl: STUB_TRADE_URL },
  );
  const sales: SellerSale[] = [
    toSend,
    sale(
      STUB_ORDERS.sent,
      'FL-3HX8PN',
      '41000000059',
      'AK-47 | Wild Lotus',
      'ak47',
      21_420,
      536,
      0.148712,
      hours(-3),
      {
        state: 'sent',
        tradeOfferId: '7300000001',
        reportedAt: new Date(now.getTime() - 23 * 60_000).toISOString(),
        acceptBy: hours(11.6).toISOString(),
        confirmation: 'mobile',
      },
    ),
    sale(
      STUB_ORDERS.cancel,
      'FL-Q5WD2R',
      '41000000067',
      'M4A1-S | Printstream',
      'm4a1s',
      8_815,
      221,
      0.3802,
      hours(-30),
      {
        state: 'cancel_offer',
        tradeOfferId: '7300000002',
        offerEndsAt: hours(300).toISOString(),
        checkFrom: null,
      },
    ),
    sale(
      STUB_ORDERS.protection,
      'FL-M9TB4E',
      '41000000075',
      'AK-47 | Bloodsport',
      'ak47b',
      11_940,
      299,
      0.221,
      hours(-26),
      {
        state: 'in_protection',
        earliestAt: hours(148).toISOString(),
      },
    ),
  ];
  const follow = (
    item: SellerSale,
    step: ExtensionSaleToFollow['step'],
    offer: string | null,
  ): ExtensionSaleToFollow => ({
    orderId: item.orderId,
    reference: item.reference,
    step,
    copy: {
      assetId: item.assetId,
      listedAssetId: item.assetId,
      marketHashName: item.marketHashName,
    },
    buyer: { steamId: STUB_BUYER_STEAM_ID, partnerAccountId: STUB_BUYER_ACCOUNT_ID },
    buyerTradeUrl: step === 'send' ? STUB_TRADE_URL : null,
    offer: offer === null ? null : { tradeOfferId: offer },
    placedAt: item.placedAt,
    sendBy: step === 'send' ? hours(11.7).toISOString() : null,
    acceptBy: step === 'confirm' ? hours(11.6).toISOString() : null,
    orderEnded: false,
  });
  const [toSendSale, sentSale, cancelSale, protectionSale] = sales;
  if (
    toSendSale === undefined ||
    sentSale === undefined ||
    cancelSale === undefined ||
    protectionSale === undefined
  ) {
    throw new Error('the stub has four sales');
  }
  return {
    extensionOrigin: `chrome-extension://${extensionId}`,
    sellerSteamId: STUB_SELLER_STEAM_ID,
    salesToFollow: [
      follow(toSendSale, 'send', null),
      follow(sentSale, 'confirm', '7300000001'),
      follow(cancelSale, 'cancel_offer', '7300000002'),
      follow(protectionSale, 'watch', null),
    ],
    observations: [],
    observationLimit: 20,
    observationsRefused: 0,
    observationRetryAfter: 300,
    pairingCodes: new Set([STUB_PAIRING_CODE]),
    tokens: new Set(),
    popup: {
      seller: {
        steamId: STUB_SELLER_STEAM_ID,
        displayName: 'Player One',
        avatarUrl: null,
        readiness: { state: 'ready' },
      },
      available: usd(24_917),
      pending: usd(91_340),
      paid: usd(120_000),
      liveListings: 6,
      paidLately: [],
      steam: null,
      sales,
    },
    salesToSend: [
      {
        orderId: STUB_ORDERS.toSend,
        sendBy: hours(11.7).toISOString(),
        buyerTradeUrl: STUB_TRADE_URL,
        partnerAccountId: STUB_BUYER_ACCOUNT_ID,
        assetIds: [STUB_ASSETS.sold],
        sale: toSend,
      },
    ],
    inventory: {
      state: 'read',
      checkedAt: new Date(now.getTime() - 12 * 60_000).toISOString(),
      extent: 'whole',
      copies: [
        {
          assetId: STUB_ASSETS.listed,
          marketHashName: 'AWP | Asiimov (Field-Tested)',
          float: 0.2655,
          here: {
            state: 'listed',
            listingId: '1e2d3c4b-5a69-4788-9a0b-1c2d3e4f5a6b',
            price: usd(48_295),
          },
          lowestHere: usd(48_295),
          referenceLow: usd(47_000),
          suggested: usd(48_294),
        },
        {
          assetId: STUB_ASSETS.other,
          marketHashName: 'AK-47 | Wild Lotus (Minimal Wear)',
          float: 0.148712,
          here: { state: 'not_listed' },
          lowestHere: usd(21_990),
          referenceLow: usd(20_500),
          suggested: usd(21_420),
        },
        {
          assetId: STUB_ASSETS.sold,
          marketHashName: 'Bayonet | Tiger Tooth (Factory New)',
          float: 0.031047,
          here: {
            state: 'held',
            listingId: '2f3e4d5c-6b7a-4899-8a1b-2c3d4e5f6a7b',
            orderId: STUB_ORDERS.toSend,
          },
          lowestHere: null,
          referenceLow: null,
          suggested: null,
        },
        {
          assetId: STUB_ASSETS.plain,
          marketHashName: 'P250 | Sand Dune (Battle-Scarred)',
          float: null,
          here: { state: 'not_listed' },
          lowestHere: null,
          referenceLow: null,
          suggested: null,
        },
      ],
    },
    reports: [],
    cancelled: [],
    requests: [],
    steamSignIns: [],
    steamSaysOf: () => 'taken',
    wrongCodes: 0,
    pairingBusy: false,
    now: () => now,
  };
}

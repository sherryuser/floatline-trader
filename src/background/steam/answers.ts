/**
 * Steam's answers, read. Strict about what decides (an offer's id, state, partner and items; a
 * trade's id, status, partner and the assets given with their ids): an entry whose deciding field
 * is missing or not of its shape is not read at all, so nothing is ever reported about it. Lenient
 * about the rest: an id or a time may come as text or as a number, an empty list may be left out,
 * and fields this version does not use are ignored.
 */
import type { ObservedOffer, ObservedTrade } from '../../contract.ts';
import { steamWords } from '../../sale/send-answer.ts';
import { Sealed } from './sealed.ts';
import type { SteamSecret } from './sealed.ts';

const STEAM_ID = /^[1-9][0-9]{0,19}$/;
const SESSION_ID = /^[0-9a-fA-F]{8,64}$/;
const ACCESS_TOKEN = /^[A-Za-z0-9_.-]{16,4096}$/;

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Reflect.get(value, key)
    : undefined;
}

/** A Steam id as decimal text. A number is taken only while it is exact (Steam's ids overflow). */
export function idOf(value: unknown): string | null {
  if (typeof value === 'string') return STEAM_ID.test(value) ? value : null;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  return null;
}

/** An id that Steam writes as "0" for "none". */
function optionalIdOf(value: unknown): string | null {
  return value === '0' || value === 0 ? null : idOf(value);
}

/** An app or context id: small, kept as text, as the contract takes it. */
function smallIdOf(value: unknown): string | null {
  if (typeof value === 'string') return /^(0|[1-9][0-9]{0,9})$/.test(value) ? value : null;
  if (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 4_294_967_295
  ) {
    return String(value);
  }
  return null;
}

function integerOf(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : null;
  if (typeof value === 'string' && /^-?[0-9]{1,15}$/.test(value)) return Number(value);
  return null;
}

/** Steam's times are Unix seconds, kept as such; 0 or nothing means none. */
function timeOf(value: unknown): number | null {
  const seconds = integerOf(value);
  if (seconds === null || seconds <= 0 || seconds > 8_589_934_591) return null;
  return seconds;
}

/** At most this many items of one offer or trade are reported (the contract's limit). */
const MAX_ITEMS = 50;

function listOf(value: unknown): readonly unknown[] | null {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : null;
}

// Who is signed in.

/** Steam's access token, with what it says of itself. */
export interface SteamToken {
  readonly secret: SteamSecret;
  /** The account it is for, or null when it does not say. */
  readonly steamId: string | null;
  /** What it may be used on, in Steam's words: `web:community`, `web:store`. */
  readonly audience: readonly string[];
  /** Unix seconds, read by an addition alone (`Addition` in `../worker.ts`). */
  readonly issuedAt: number | null;
  /** Unix seconds. */
  readonly expiresAt: number | null;
}

/** What one place in the browser tells of its Steam session. */
export interface SteamSignIn {
  /** `signed_out`: it says no one is signed in. `not_said`: it says nothing of it. */
  readonly account:
    | { readonly state: 'signed_in'; readonly steamId: string }
    | { readonly state: 'signed_out' }
    | { readonly state: 'not_said' };
  readonly sessionId: SteamSecret | null;
  readonly token: SteamToken | null;
}

function claimsOf(token: string): unknown {
  const payload = token.split('.')[1];
  if (payload === undefined) return null;
  try {
    return JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/')));
  } catch {
    return null;
  }
}

function readToken(text: string | undefined): SteamToken | null {
  if (text === undefined || !ACCESS_TOKEN.test(text)) return null;
  const claims = claimsOf(text);
  const audience = field(claims, 'aud');
  return {
    secret: new Sealed(text),
    steamId: idOf(field(claims, 'sub')),
    audience: (Array.isArray(audience) ? audience : [audience]).filter(
      (entry): entry is string =>
        typeof entry === 'string' && /^[a-z_]{1,20}(:[a-z_]{1,20})?$/.test(entry),
    ),
    issuedAt: timeOf(field(claims, 'iat')),
    expiresAt: timeOf(field(claims, 'exp')),
  };
}

function readSessionId(text: string | undefined): SteamSecret | null {
  return text !== undefined && SESSION_ID.test(text) ? new Sealed(text) : null;
}

/** The page's own scripts, written in it: nothing a person wrote on the page is among them. */
function inlineScripts(html: string): string {
  return [...html.matchAll(/<script\b(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((script) => script[1] ?? '')
    .join('\n');
}

/**
 * `g_steamID` and `g_sessionID` from the page's own scripts, and the access token from the
 * attribute Steam puts it in, whichever element carries it.
 */
export function readSignInPage(html: string): SteamSignIn {
  const scripts = inlineScripts(html);
  const named = /\bg_steamID\s*=\s*(?:false|"([0-9]*)")/.exec(scripts);
  const steamId = named?.[1] ?? '';
  return {
    account:
      named === null
        ? { state: 'not_said' }
        : STEAM_ID.test(steamId)
          ? { state: 'signed_in', steamId }
          : { state: 'signed_out' },
    sessionId: readSessionId(/\bg_sessionID\s*=\s*"([0-9a-fA-F]+)"/.exec(scripts)?.[1]),
    token: readToken(
      /<[a-z][^<>]*\sdata-loyalty_webapi_token="(?:&quot;)?([A-Za-z0-9_.-]+)(?:&quot;)?"/i.exec(
        html,
      )?.[1],
    ),
  };
}

/** The two cookies of `steamcommunity.com` this extension may read, by Steam's names. */
export type SteamCookieName = 'steamLoginSecure' | 'sessionid';

/** `steamLoginSecure` is `<SteamID>||<token>`, its `||` mostly written `%7C%7C`. */
export function readSignInCookies(login: string | null, sessionId: string | null): SteamSignIn {
  const [steamId = '', token] = (login ?? '').replace(/%7C%7C/i, '||').split('||');
  return {
    account: STEAM_ID.test(steamId) ? { state: 'signed_in', steamId } : { state: 'not_said' },
    sessionId: readSessionId(sessionId ?? undefined),
    token: readToken(token),
  };
}

// The new trade offer page.

export interface NewOfferPageValues {
  /** The account signed in, if the page names one. */
  readonly signedInSteamId: string | null;
  readonly partnerSteamId: string | null;
  readonly holdDaysMine: number | null;
  readonly holdDaysTheirs: number | null;
}

export function readNewOfferPage(html: string): NewOfferPageValues {
  const days = (name: string) => {
    const found = new RegExp(`var ${name} = ([0-9]{1,4});`).exec(html)?.[1];
    return found === undefined ? null : Number(found);
  };
  const partner = /var g_ulTradePartnerSteamID = '([0-9]+)';/.exec(html)?.[1];
  const signedIn = /g_steamID = "([0-9]+)"/.exec(html)?.[1];
  return {
    signedInSteamId: signedIn !== undefined && STEAM_ID.test(signedIn) ? signedIn : null,
    partnerSteamId: partner !== undefined && STEAM_ID.test(partner) ? partner : null,
    holdDaysMine: days('g_daysMyEscrow'),
    holdDaysTheirs: days('g_daysTheirEscrow'),
  };
}

// The reads.

export interface Read<T> {
  readonly entries: readonly T[];
  /** Entries left out because a deciding field was missing or not of its shape. */
  readonly unreadable: number;
}

function offerItems(value: unknown): ObservedOffer['itemsToGive'] | null {
  const list = listOf(value);
  if (list === null || list.length > MAX_ITEMS) return null;
  const items: ObservedOffer['itemsToGive'][number][] = [];
  for (const entry of list) {
    const appId = smallIdOf(field(entry, 'appid'));
    const contextId = smallIdOf(field(entry, 'contextid'));
    const assetId = idOf(field(entry, 'assetid'));
    if (appId === null || contextId === null || assetId === null) return null;
    items.push({ appId, contextId, assetId });
  }
  return items;
}

function confirmationMethodOf(value: unknown): 0 | 1 | 2 | null {
  const method = integerOf(value);
  return method === 0 || method === 1 || method === 2 ? method : null;
}

export function readOffer(value: unknown): ObservedOffer | null {
  const tradeOfferId = idOf(field(value, 'tradeofferid'));
  const partner = integerOf(field(value, 'accountid_other'));
  const state = integerOf(field(value, 'trade_offer_state'));
  const itemsToGive = offerItems(field(value, 'items_to_give'));
  const itemsToReceive = offerItems(field(value, 'items_to_receive'));
  const timeCreated = timeOf(field(value, 'time_created'));
  const timeUpdated = timeOf(field(value, 'time_updated')) ?? timeCreated;
  if (
    tradeOfferId === null ||
    partner === null ||
    partner <= 0 ||
    partner > 4_294_967_295 ||
    state === null ||
    state < 0 ||
    state > 255 ||
    itemsToGive === null ||
    itemsToReceive === null ||
    timeCreated === null ||
    timeUpdated === null
  ) {
    return null;
  }
  return {
    tradeOfferId,
    partnerAccountId: partner,
    state,
    itemsToGive,
    itemsToReceive,
    timeCreated,
    timeUpdated,
    expirationTime: timeOf(field(value, 'expiration_time')),
    escrowEndDate: timeOf(field(value, 'escrow_end_date')),
    confirmationMethod: confirmationMethodOf(field(value, 'confirmation_method')),
    tradeId: optionalIdOf(field(value, 'tradeid')),
  };
}

/** `IEconService/GetTradeOffers/v1`: the sent offers, or null when the answer is not of its shape. */
export function readSentOffers(json: unknown): Read<ObservedOffer> | null {
  const response = field(json, 'response');
  if (typeof response !== 'object' || response === null) return null;
  const list = listOf(field(response, 'trade_offers_sent'));
  if (list === null) return null;
  const entries = list.map(readOffer);
  const read = entries.filter((entry): entry is ObservedOffer => entry !== null);
  return { entries: read, unreadable: entries.length - read.length };
}

function tradeAssets(value: unknown): ObservedTrade['given'] | null {
  const list = listOf(value);
  if (list === null || list.length > MAX_ITEMS) return null;
  const assets: ObservedTrade['given'][number][] = [];
  for (const entry of list) {
    const appId = smallIdOf(field(entry, 'appid'));
    const contextId = smallIdOf(field(entry, 'contextid'));
    const assetId = idOf(field(entry, 'assetid'));
    if (appId === null || contextId === null || assetId === null) return null;
    assets.push({
      appId,
      contextId,
      assetId,
      newAssetId: optionalIdOf(field(entry, 'new_assetid')),
      newContextId: smallIdOf(field(entry, 'new_contextid')),
    });
  }
  return assets;
}

export function readTrade(value: unknown): ObservedTrade | null {
  const tradeId = idOf(field(value, 'tradeid'));
  const partnerSteamId = idOf(field(value, 'steamid_other'));
  const status = integerOf(field(value, 'status'));
  const given = tradeAssets(field(value, 'assets_given'));
  const received = tradeAssets(field(value, 'assets_received'));
  const timeInit = timeOf(field(value, 'time_init'));
  if (
    tradeId === null ||
    partnerSteamId === null ||
    status === null ||
    status < 0 ||
    status > 255 ||
    given === null ||
    received === null ||
    timeInit === null
  ) {
    return null;
  }
  return {
    tradeId,
    partnerSteamId,
    status,
    timeInit,
    timeSettlement: timeOf(field(value, 'time_settlement')),
    timeEscrowEnd: timeOf(field(value, 'time_escrow_end')),
    rollbackTradeId: optionalIdOf(field(value, 'rollback_trade')),
    given,
    received,
  };
}

export interface TradeHistoryPage extends Read<ObservedTrade> {
  /** Whether Steam says there are older trades. */
  readonly more: boolean;
  /** Where the next, older page starts: the last trade of this one as Steam listed it. */
  readonly last: { readonly tradeId: string; readonly timeInitSeconds: number } | null;
}

/** `IEconService/GetTradeHistory/v1`: one page, newest first, or null when not of its shape. */
export function readTradeHistory(json: unknown): TradeHistoryPage | null {
  const response = field(json, 'response');
  if (typeof response !== 'object' || response === null) return null;
  const list = listOf(field(response, 'trades'));
  if (list === null) return null;
  const entries = list.map(readTrade);
  const read = entries.filter((entry): entry is ObservedTrade => entry !== null);
  const lastRaw = list.at(-1);
  const lastId = idOf(field(lastRaw, 'tradeid'));
  const lastTime = integerOf(field(lastRaw, 'time_init'));
  return {
    entries: read,
    unreadable: entries.length - read.length,
    more: field(response, 'more') === true,
    last:
      lastId === null || lastTime === null ? null : { tradeId: lastId, timeInitSeconds: lastTime },
  };
}

// Sending and cancelling.

export type SendAnswer =
  | {
      readonly state: 'sent';
      readonly tradeOfferId: string;
      readonly confirmation: 'mobile' | 'email' | 'none';
    }
  /** Steam gave words in place of an offer (`strError`). Whether it made one is `rulesOfferOut`'s. */
  | { readonly state: 'refused'; readonly message: string };

/** `POST /tradeoffer/new/send`, answered with JSON. Null when not of its shape. */
export function readSendAnswer(json: unknown): SendAnswer | null {
  const id = idOf(field(json, 'tradeofferid'));
  if (id !== null) {
    const confirmation =
      field(json, 'needs_mobile_confirmation') === true
        ? 'mobile'
        : field(json, 'needs_email_confirmation') === true
          ? 'email'
          : 'none';
    return { state: 'sent', tradeOfferId: id, confirmation };
  }
  const message = steamWords(field(json, 'strError'));
  return message === null ? null : { state: 'refused', message };
}

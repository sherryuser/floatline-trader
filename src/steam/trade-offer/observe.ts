/**
 * Reading Steam's new trade offer page (`/tradeoffer/new/`). Steam keeps the offer in page
 * variables its own scripts define: `g_rgCurrentTradeStatus` (what each side puts in),
 * `g_ulTradePartnerSteamID` and `g_strTradePartnerPersonaName` (who it goes to),
 * `g_daysMyEscrow` and `g_daysTheirEscrow` (the hold Steam would put on it), and the message box
 * `#trade_offer_note`. This reads those and nothing else: never `g_sessionID`, never a cookie.
 */
import type { OfferAsset, TradeOfferObservation } from '../../sale/checks.ts';
import { field, listOf, STEAM_NUMBER } from '../shape.ts';

/** Steam writes some numbers as text and some as numbers; either is read. */
function numberOf(value: unknown): number | null {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : null;
}

function textOf(value: unknown): string | null {
  if (typeof value === 'string') return value;
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : null;
}

function readAsset(value: unknown): OfferAsset | null {
  const appid = numberOf(field(value, 'appid'));
  const contextid = textOf(field(value, 'contextid'));
  const assetid = textOf(field(value, 'assetid'));
  const amount = numberOf(field(value, 'amount'));
  if (appid === null || contextid === null || assetid === null || amount === null) return null;
  return { appid, contextid, assetid, amount };
}

interface Side {
  readonly assets: OfferAsset[];
  readonly currencies: number;
}

function readSide(value: unknown): Side | null {
  const assets = listOf(readAsset)(field(value, 'assets'));
  const currency = field(value, 'currency');
  if (assets === null || !Array.isArray(currency)) return null;
  return { assets, currencies: currency.length };
}

/** The page variables this reads, by name, so that nothing else can be read by mistake. */
export const TRADE_PAGE_VARIABLES = [
  'g_rgCurrentTradeStatus',
  'g_ulTradePartnerSteamID',
  'g_strTradePartnerPersonaName',
  'g_daysMyEscrow',
  'g_daysTheirEscrow',
] as const;

type TradePageVariable = (typeof TRADE_PAGE_VARIABLES)[number];

function variable(page: object, name: TradePageVariable): unknown {
  return Reflect.get(page, name);
}

function holdDays(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function steamIdOf(value: unknown): string | null {
  // Steam writes it as a string: a SteamID64 does not fit in a JavaScript number.
  return typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value) ? value : null;
}

const NO_ASSETS: readonly OfferAsset[] = [];

/** The message box's text. Checked by tag, so that it works whichever window made the element. */
function noteText(note: HTMLElement | null): string {
  if (note?.tagName !== 'TEXTAREA') return '';
  const value: unknown = Reflect.get(note, 'value');
  return typeof value === 'string' ? value : '';
}

/** What the page shows now. `page` is the page's own window (the agent runs in Steam's world). */
export function observeTradeOffer(page: object, document: Document): TradeOfferObservation {
  const status = variable(page, 'g_rgCurrentTradeStatus');
  const me = readSide(field(status, 'me'));
  const them = readSide(field(status, 'them'));
  const note = document.getElementById('trade_offer_note');
  const name = variable(page, 'g_strTradePartnerPersonaName');
  return {
    partnerSteamId: steamIdOf(variable(page, 'g_ulTradePartnerSteamID')),
    partnerName: typeof name === 'string' && name.length > 0 ? name : null,
    mine: me === null || them === null ? NO_ASSETS : me.assets,
    theirs: me === null || them === null ? NO_ASSETS : them.assets,
    myCurrencies: me === null || them === null ? 0 : me.currencies,
    theirCurrencies: me === null || them === null ? 0 : them.currencies,
    message: noteText(note),
    holdDaysMine: holdDays(variable(page, 'g_daysMyEscrow')),
    holdDaysTheirs: holdDays(variable(page, 'g_daysTheirEscrow')),
  };
}

export type OfferSent =
  | {
      readonly state: 'sent';
      readonly tradeOfferId: string;
      readonly confirmation: 'mobile' | 'email' | 'none';
    }
  | { readonly state: 'unreadable' };

export function readSendAnswer(answer: unknown): OfferSent {
  const id = textOf(field(answer, 'tradeofferid'));
  if (id === null || !STEAM_NUMBER.test(id)) return { state: 'unreadable' };
  const confirmation =
    field(answer, 'needs_mobile_confirmation') === true
      ? 'mobile'
      : field(answer, 'needs_email_confirmation') === true
        ? 'email'
        : 'none';
  return { state: 'sent', tradeOfferId: id, confirmation };
}

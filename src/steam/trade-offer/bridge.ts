/**
 * The messages between the extension's two scripts on Steam's trade offer page: the agent, which
 * runs in the page's own world to read Steam's variables and call Steam's functions, and the
 * panel, which runs apart from the page and talks to the rest of the extension.
 */
import type {
  CheckId,
  CheckOutcome,
  ExpectedOffer,
  OfferAsset,
  TradeOfferObservation,
} from '../../sale/checks.ts';
import { createBridge } from '../bridge.ts';
import {
  field,
  finite,
  flag,
  listOf,
  matching,
  oneOf,
  readNullable,
  STEAM_NUMBER,
  text,
} from '../shape.ts';

export type ToAgent =
  /** Put the copy in the offer, write the message, and check every send against `expected`. */
  | { readonly kind: 'prepare'; readonly expected: ExpectedOffer; readonly message: string }
  /** An offer for this sale may be out already: let nothing be sent from this page. */
  | { readonly kind: 'hold' }
  /** The seller pressed the panel's Send offer: do what Steam's own ready and send buttons do. */
  | { readonly kind: 'send' }
  /** The worker has written the attempt down: the send the agent asked about may go, once. */
  | { readonly kind: 'go' }
  /** It may not: Steam's page is told so, and the panel says why. */
  | { readonly kind: 'stay' };

export type ToPanel =
  | {
      readonly kind: 'observed';
      readonly observation: TradeOfferObservation;
      readonly item: 'adding' | 'in_offer' | 'not_found';
    }
  /** Send was pressed and a check failed: nothing was sent. `letGo`: after the panel's `go`. */
  | {
      readonly kind: 'blocked';
      readonly outcomes: readonly CheckOutcome[];
      readonly letGo: boolean;
    }
  /** Send was pressed and every check passed: it waits for the panel's `go` or `stay`. */
  | { readonly kind: 'ready_to_send' }
  /** Nothing is sent from this page, as the panel asked: it stands guard. */
  | { readonly kind: 'holding' }
  /** A captcha stands before sending: the seller answers it in Steam's page. */
  | { readonly kind: 'captcha' }
  | {
      readonly kind: 'sent';
      readonly tradeOfferId: string;
      readonly confirmation: 'mobile' | 'email' | 'none';
      readonly observation: TradeOfferObservation;
    }
  /** Steam gave no offer's id. `ruledOut`: whether its answer says it made none (`rulesOfferOut`). */
  | { readonly kind: 'send_failed'; readonly ruledOut: boolean };

const steamNumber = matching(STEAM_NUMBER);
const checkId = oneOf<CheckId>(['partner', 'item', 'nothing_else', 'message', 'no_hold']);

function readExpected(value: unknown): ExpectedOffer | null {
  const partnerAccountId = finite(field(value, 'partnerAccountId'));
  const assetId = steamNumber(field(value, 'assetId'));
  const reference = text(field(value, 'reference'));
  if (partnerAccountId === null || !Number.isInteger(partnerAccountId) || partnerAccountId <= 0) {
    return null;
  }
  if (assetId === null || reference === null || reference === '') return null;
  return { partnerAccountId, assetId, reference };
}

function readAsset(value: unknown): OfferAsset | null {
  const appid = finite(field(value, 'appid'));
  const contextid = text(field(value, 'contextid'));
  const assetid = text(field(value, 'assetid'));
  const amount = finite(field(value, 'amount'));
  if (appid === null || contextid === null || assetid === null || amount === null) return null;
  return { appid, contextid, assetid, amount };
}

export function readObservation(value: unknown): TradeOfferObservation | null {
  const partnerSteamId = readNullable(text, field(value, 'partnerSteamId'));
  const partnerName = readNullable(text, field(value, 'partnerName'));
  const mine = listOf(readAsset)(field(value, 'mine'));
  const theirs = listOf(readAsset)(field(value, 'theirs'));
  const myCurrencies = finite(field(value, 'myCurrencies'));
  const theirCurrencies = finite(field(value, 'theirCurrencies'));
  const message = text(field(value, 'message'));
  const holdDaysMine = readNullable(finite, field(value, 'holdDaysMine'));
  const holdDaysTheirs = readNullable(finite, field(value, 'holdDaysTheirs'));
  if (
    partnerSteamId === undefined ||
    partnerName === undefined ||
    mine === null ||
    theirs === null ||
    myCurrencies === null ||
    theirCurrencies === null ||
    message === null ||
    holdDaysMine === undefined ||
    holdDaysTheirs === undefined
  ) {
    return null;
  }
  return {
    partnerSteamId,
    partnerName,
    mine,
    theirs,
    myCurrencies,
    theirCurrencies,
    message,
    holdDaysMine,
    holdDaysTheirs,
  };
}

function readOutcome(value: unknown): CheckOutcome | null {
  const id = checkId(field(value, 'id'));
  if (id === null) return null;
  const state = field(value, 'state');
  if (state === 'pass') return { id, state };
  const why = text(field(value, 'why'));
  return state === 'fail' && why !== null ? { id, state, why } : null;
}

export function readToAgent(value: unknown): ToAgent | null {
  const kind = field(value, 'kind');
  switch (kind) {
    case 'prepare': {
      const expected = readExpected(field(value, 'expected'));
      const message = text(field(value, 'message'));
      return expected === null || message === null || message.length > 128
        ? null
        : { kind: 'prepare', expected, message };
    }
    case 'send':
    case 'go':
    case 'stay':
    case 'hold':
      return { kind };
    default:
      return null;
  }
}

export function readToPanel(value: unknown): ToPanel | null {
  const kind = field(value, 'kind');
  switch (kind) {
    case 'observed': {
      const observation = readObservation(field(value, 'observation'));
      const item = oneOf(['adding', 'in_offer', 'not_found'])(field(value, 'item'));
      return observation === null || item === null ? null : { kind: 'observed', observation, item };
    }
    case 'blocked': {
      const outcomes = listOf(readOutcome)(field(value, 'outcomes'));
      const letGo = flag(field(value, 'letGo'));
      return outcomes === null || letGo === null ? null : { kind: 'blocked', outcomes, letGo };
    }
    case 'ready_to_send':
    case 'holding':
    case 'captcha':
      return { kind };
    case 'sent': {
      const tradeOfferId = steamNumber(field(value, 'tradeOfferId'));
      const confirmation = oneOf(['mobile', 'email', 'none'])(field(value, 'confirmation'));
      const observation = readObservation(field(value, 'observation'));
      return tradeOfferId === null || confirmation === null || observation === null
        ? null
        : { kind: 'sent', tradeOfferId, confirmation, observation };
    }
    case 'send_failed': {
      const ruledOut = flag(field(value, 'ruledOut'));
      return ruledOut === null ? null : { kind: 'send_failed', ruledOut };
    }
    default:
      return null;
  }
}

export const tradeOfferBridge = createBridge(
  'floatline-extension-trade-offer',
  readToAgent,
  readToPanel,
);

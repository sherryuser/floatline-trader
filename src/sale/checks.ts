/**
 * The checks an offer passes before it may be sent: it goes to the buyer, it gives exactly the
 * copy sold and nothing else on either side, its message carries the sale's reference, and Steam
 * would not hold the trade. Pure: the trade offer page's agent runs them on what Steam's page
 * shows, at the moment Send is pressed, and the panel draws them as they change.
 */

/** One item in an offer as Steam's page records it (`g_rgCurrentTradeStatus`). */
export interface OfferAsset {
  readonly appid: number;
  readonly contextid: string;
  readonly assetid: string;
  readonly amount: number;
}

/** What Steam's trade offer page shows about the offer being made. */
export interface TradeOfferObservation {
  /** The partner's SteamID64, as the page names it; null when the page does not. */
  readonly partnerSteamId: string | null;
  readonly partnerName: string | null;
  readonly mine: readonly OfferAsset[];
  readonly theirs: readonly OfferAsset[];
  /** How many kinds of currency each side puts in (Steam wallet funds, gems). */
  readonly myCurrencies: number;
  readonly theirCurrencies: number;
  readonly message: string;
  /** Days Steam would hold the trade for each side; null when the page does not say. */
  readonly holdDaysMine: number | null;
  readonly holdDaysTheirs: number | null;
}

/** What the offer for one sale must be, as the API gives it. */
export interface ExpectedOffer {
  readonly partnerAccountId: number;
  readonly assetId: string;
  readonly reference: string;
}

export const CS2_APP_ID = 730;
/** CS2's tradable inventory. Context 16 holds trade-protected copies, which Steam keeps apart. */
export const CS2_TRADABLE_CONTEXT = '2';

/** A SteamID64 of an individual account is this plus its account id (a trade link's `partner`). */
const STEAM_INDIVIDUAL_BASE = 76_561_197_960_265_728n;

export function accountIdOfSteamId(steamId: string): number | null {
  if (!/^[1-9][0-9]{0,19}$/.test(steamId)) return null;
  const accountId = BigInt(steamId) - STEAM_INDIVIDUAL_BASE;
  if (accountId <= 0n || accountId > 4_294_967_295n) return null;
  return Number(accountId);
}

/** The message the extension writes into the offer. */
export function offerMessage(reference: string): string {
  return `Floatline sale ${reference}`;
}

export type CheckId = 'partner' | 'item' | 'nothing_else' | 'message' | 'no_hold';

export type CheckOutcome =
  | { readonly id: CheckId; readonly state: 'pass' }
  | { readonly id: CheckId; readonly state: 'fail'; readonly why: string };

export const CHECK_ORDER: readonly CheckId[] = [
  'partner',
  'item',
  'nothing_else',
  'message',
  'no_hold',
];

function pass(id: CheckId): CheckOutcome {
  return { id, state: 'pass' };
}

function fail(id: CheckId, why: string): CheckOutcome {
  return { id, state: 'fail', why };
}

function checkPartner(seen: TradeOfferObservation, expected: ExpectedOffer): CheckOutcome {
  if (seen.partnerSteamId === null)
    return fail('partner', 'Steam’s page does not name the partner.');
  return accountIdOfSteamId(seen.partnerSteamId) === expected.partnerAccountId
    ? pass('partner')
    : fail('partner', 'This offer goes to another Steam account, not the buyer.');
}

function checkItem(seen: TradeOfferObservation, expected: ExpectedOffer): CheckOutcome {
  const sold = seen.mine.find((asset) => asset.assetid === expected.assetId);
  if (sold === undefined) {
    return seen.mine.length === 0
      ? fail('item', 'The sold item is not in the offer yet.')
      : fail('item', 'The item in the offer is not the one sold.');
  }
  if (sold.appid !== CS2_APP_ID || sold.contextid !== CS2_TRADABLE_CONTEXT) {
    return fail('item', 'The item in the offer is not from your tradable CS2 inventory.');
  }
  if (sold.amount !== 1) return fail('item', 'The offer gives more than one of the item.');
  return pass('item');
}

function checkNothingElse(seen: TradeOfferObservation, expected: ExpectedOffer): CheckOutcome {
  if (seen.theirs.length > 0 || seen.theirCurrencies > 0) {
    return fail('nothing_else', 'The offer asks the buyer for something. It must ask for nothing.');
  }
  const others = seen.mine.filter((asset) => asset.assetid !== expected.assetId);
  if (others.length > 0 || seen.myCurrencies > 0) {
    return fail('nothing_else', 'The offer gives more than the sold item. Remove the rest.');
  }
  return pass('nothing_else');
}

function checkMessage(seen: TradeOfferObservation, expected: ExpectedOffer): CheckOutcome {
  const words = seen.message.split(/[^A-Za-z0-9-]+/);
  return words.includes(expected.reference)
    ? pass('message')
    : fail('message', `The message must carry ${expected.reference}.`);
}

function checkNoHold(seen: TradeOfferObservation): CheckOutcome {
  if (seen.holdDaysMine === null || seen.holdDaysTheirs === null) {
    return fail('no_hold', 'Steam’s page does not say whether it would hold this trade.');
  }
  const days = Math.max(seen.holdDaysMine, seen.holdDaysTheirs);
  return days === 0
    ? pass('no_hold')
    : fail(
        'no_hold',
        `Steam would hold this trade for ${days} ${days === 1 ? 'day' : 'days'}. A Floatline sale needs a trade Steam does not hold.`,
      );
}

/** Every check, in the panel's order. */
export function checkOffer(
  seen: TradeOfferObservation,
  expected: ExpectedOffer,
): readonly CheckOutcome[] {
  return CHECK_ORDER.map((id) => {
    switch (id) {
      case 'partner':
        return checkPartner(seen, expected);
      case 'item':
        return checkItem(seen, expected);
      case 'nothing_else':
        return checkNothingElse(seen, expected);
      case 'message':
        return checkMessage(seen, expected);
      case 'no_hold':
        return checkNoHold(seen);
    }
  });
}

export function allPass(outcomes: readonly CheckOutcome[]): boolean {
  return outcomes.every((outcome) => outcome.state === 'pass');
}

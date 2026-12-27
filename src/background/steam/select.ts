/**
 * Of everything Steam shows of the seller's offers and trades, what concerns the followed sales,
 * and so what may leave the browser:
 *
 * - the offer a sale already names;
 * - an offer to a sale's buyer that gives that sale's copy;
 * - a trade with a sale's buyer in which that copy was given;
 * - and the trade that undid such a trade (Steam links the two by `rollback_trade`).
 *
 * Nothing else is chosen: not another offer to the same buyer, not a trade with anyone else, not
 * an offer giving the copy to someone else. Pure, so that this promise is tested on its own.
 */
import type { ExtensionSaleToFollow, ObservedOffer, ObservedTrade } from '../../contract.ts';

/** CS2's app id, as text, as the contract keeps app ids. */
const CS2_APP_ID = '730';

/** Steam's offer states in which the buyer can still accept, or the seller must still confirm. */
const OPEN_OFFER_STATES: ReadonlySet<number> = new Set([2, 9]);

/** Steam's offer states in which the buyer took the offer: accepted, or taken and held by Steam. */
const TAKEN_OFFER_STATES: ReadonlySet<number> = new Set([3, 11]);
/** Floatline's clock and Steam's: an offer for a sale is made after it, by either. */
const CLOCKS_MARGIN_MS = 3_600_000;

export function isOpenOffer(offer: ObservedOffer): boolean {
  return OPEN_OFFER_STATES.has(offer.state);
}

/** The copy's ids: the one listed and the one Floatline last read, which can differ. */
function copyIds(sale: ExtensionSaleToFollow): ReadonlySet<string> {
  return new Set([sale.copy.assetId, sale.copy.listedAssetId]);
}

/** Whether an offer gives this sale's copy to this sale's buyer, or is the offer the sale names. */
export function offerConcerns(offer: ObservedOffer, sale: ExtensionSaleToFollow): boolean {
  // Only offers to the sale's buyer: one the sale names that goes to anyone else is not this sale's.
  if (offer.partnerAccountId !== sale.buyer.partnerAccountId) return false;
  if (sale.offer !== null && offer.tradeOfferId === sale.offer.tradeOfferId) return true;
  const ids = copyIds(sale);
  return offer.itemsToGive.some((item) => item.appId === CS2_APP_ID && ids.has(item.assetId));
}

function tradeConcerns(trade: ObservedTrade, sale: ExtensionSaleToFollow): boolean {
  if (trade.partnerSteamId !== sale.buyer.steamId) return false;
  const ids = copyIds(sale);
  return trade.given.some((asset) => asset.appId === CS2_APP_ID && ids.has(asset.assetId));
}

export interface Observations {
  readonly offers: readonly ObservedOffer[];
  readonly trades: readonly ObservedTrade[];
}

export function selectObservations(
  sales: readonly ExtensionSaleToFollow[],
  offers: readonly ObservedOffer[],
  trades: readonly ObservedTrade[],
): Observations {
  const chosenOffers = offers.filter((offer) => sales.some((sale) => offerConcerns(offer, sale)));
  const direct = trades.filter((trade) => sales.some((sale) => tradeConcerns(trade, sale)));
  const directIds = new Set(direct.map((trade) => trade.tradeId));
  const linkedIds = new Set(
    direct.flatMap((trade) => (trade.rollbackTradeId === null ? [] : [trade.rollbackTradeId])),
  );
  const chosenTrades = trades.filter(
    (trade) =>
      directIds.has(trade.tradeId) ||
      linkedIds.has(trade.tradeId) ||
      (trade.rollbackTradeId !== null && directIds.has(trade.rollbackTradeId)),
  );
  return { offers: chosenOffers, trades: chosenTrades };
}

/** An open offer for this sale among the sent ones: the one to report instead of sending. */
export function openOfferFor(
  sale: ExtensionSaleToFollow,
  offers: readonly ObservedOffer[],
): ObservedOffer | null {
  return offers.find((offer) => isOpenOffer(offer) && offerConcerns(offer, sale)) ?? null;
}

/**
 * An offer for this sale that its buyer has taken already, made since the sale, by whatever hand: the
 * copy is theirs or on its way, and there is nothing left to send. Floatline names an offer only while
 * it is open, so it may go on asking for one.
 */
export function takenOfferFor(
  sale: ExtensionSaleToFollow,
  offers: readonly ObservedOffer[],
): ObservedOffer | null {
  const from = new Date(sale.placedAt).getTime() - CLOCKS_MARGIN_MS;
  return (
    offers.find(
      (offer) =>
        TAKEN_OFFER_STATES.has(offer.state) &&
        offerConcerns(offer, sale) &&
        offer.timeCreated * 1000 >= from,
    ) ?? null
  );
}

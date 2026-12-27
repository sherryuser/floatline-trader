/**
 * Where an open sale stands, in one word: what the popup draws it by, and what the toolbar's badge counts.
 */
import type { SellerSale } from '../contract.ts';
import type { FollowView } from '../messages.ts';

/** Steam's numbers for an offer the buyer may accept, and for one that waits for the seller's own confirmation. */
const OPEN = 2;
const AWAITS_CONFIRMATION = 9;

export type Stage =
  /** Waits for the seller's offer. */
  | 'to_send'
  /** The offer is made, and Steam waits for the seller to confirm it. */
  | 'confirm'
  /** With the buyer, to accept. */
  | 'waiting'
  /** The offer is over, and Floatline has not decided the sale yet. */
  | 'ended'
  /** The sale is over, and its offer is still to be canceled. */
  | 'to_cancel'
  /** The buyer has it. */
  | 'accepted'
  /** A person at Floatline looks at it. */
  | 'with_us';

/**
 * Of a sale whose offer is out: what this browser saw of the offer last, then what Floatline kept of such a look, then
 * Steam's answer to the send.
 */
function stageOfSent(
  sale: SellerSale,
  confirmation: 'mobile' | 'email' | 'none' | null,
  follow: FollowView | undefined,
): Stage {
  if (follow?.offerState === AWAITS_CONFIRMATION) return 'confirm';
  if (follow?.offerState === OPEN) return 'waiting';
  const trade = sale.followed?.trade ?? null;
  switch (trade?.state) {
    case 'confirm_in_app':
      return 'confirm';
    case 'waiting_for_buyer':
      return 'waiting';
    case 'offer_ended':
      return 'ended';
    case 'accepted':
    case 'held_by_steam':
    case 'undone':
      return 'accepted';
    case undefined:
      break;
  }
  if (follow?.step === 'confirm') return 'confirm';
  if (follow?.step === 'wait_for_buyer') return 'waiting';
  return confirmation === 'mobile' || confirmation === 'email' ? 'confirm' : 'waiting';
}

export function stageOf(sale: SellerSale, follow: FollowView | undefined): Stage {
  switch (sale.state.state) {
    case 'to_send':
      return 'to_send';
    case 'sent':
      return stageOfSent(sale, sale.state.confirmation, follow);
    case 'cancel_offer':
      return 'to_cancel';
    case 'in_protection':
    case 'delivered':
    case 'paid':
      return 'accepted';
    case 'cancelled':
    case 'reversed':
      return 'ended';
    case 'with_us':
      return 'with_us';
  }
}

/**
 * Whether the seller confirmed the offer of a sale that is past that: as Steam shows an offer still open, or by who ended
 * it. Null where neither says.
 */
export function wasConfirmed(sale: SellerSale, follow: FollowView | undefined): boolean | null {
  switch (stageOf(sale, follow)) {
    case 'to_send':
    case 'confirm':
      return false;
    case 'waiting':
    case 'accepted':
      return true;
    case 'ended':
    case 'to_cancel':
    case 'with_us':
      break;
  }
  const trade = sale.followed?.trade ?? null;
  if (trade?.state === 'offer_ended') {
    if (trade.how === 'cancelled_in_app') return false;
    if (trade.by === 'buyer') return true;
  }
  if (follow?.offerState === AWAITS_CONFIRMATION) return false;
  return follow?.offerState === OPEN ? true : null;
}

/** Whether the seller has an offer of this sale to send, or to confirm in the Steam app: what the badge counts. */
export function hasOfferToMake(sale: SellerSale, follow: FollowView | undefined): boolean {
  const stage = stageOf(sale, follow);
  return stage === 'to_send' || stage === 'confirm';
}

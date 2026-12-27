/** The messages between the agent and the panel on Steam's sent offers page. */
import { createBridge } from '../bridge.ts';
import { field, matching, STEAM_NUMBER } from '../shape.ts';

/** Run Steam's own cancel for this offer: Steam asks the seller to confirm first. */
export interface CancelCommand {
  readonly kind: 'cancel';
  readonly tradeOfferId: string;
}

export type CancelOutcome =
  | { readonly kind: 'cancelled'; readonly tradeOfferId: string }
  | { readonly kind: 'cancel_failed'; readonly tradeOfferId: string };

const offerId = matching(STEAM_NUMBER);

function readCommand(value: unknown): CancelCommand | null {
  const tradeOfferId = offerId(field(value, 'tradeOfferId'));
  return field(value, 'kind') === 'cancel' && tradeOfferId !== null
    ? { kind: 'cancel', tradeOfferId }
    : null;
}

function readOutcome(value: unknown): CancelOutcome | null {
  const tradeOfferId = offerId(field(value, 'tradeOfferId'));
  if (tradeOfferId === null) return null;
  const kind = field(value, 'kind');
  return kind === 'cancelled' || kind === 'cancel_failed' ? { kind, tradeOfferId } : null;
}

export const sentOffersBridge = createBridge(
  'floatline-extension-sent-offers',
  readCommand,
  readOutcome,
);

/**
 * The channel with the Floatline site (`externally_connectable`). Four messages, version 1:
 *
 * - Pairing. The signed-in site sends `{ type: 'floatline/pair', version: 1, code, expiresAt }`;
 *   the extension exchanges the code for its own token and answers
 *   `{ type: 'floatline/paired', tokenId }` or `{ type: 'floatline/pair-failed', reason }`. The
 *   token itself never goes back to the page.
 * - Sending. The site's Send on a sale sends `{ type: 'floatline/send-offer', version: 1, orderId }`;
 *   it names only the sale. The worker reads everything else itself, sends the offer, and answers
 *   `{ type: 'floatline/offer-sent', tradeOfferId, confirmation }` or
 *   `{ type: 'floatline/offer-failed', reason }`.
 * - By hand. Before the site shows how to make a sale's offer by hand it sends
 *   `{ type: 'floatline/by-hand', version: 1, orderId }`; the answer is
 *   `{ type: 'floatline/by-hand-allowed', allowed }`. Not while an offer may be out already: until the
 *   worker has read the sent offers and found none.
 * - Something changed. `{ type: 'floatline/look', version: 1 }`: a sale of the signed-in player's changed, as the site's live
 *   channel told it. It names nothing, and has the worker poll now rather than at its next turn. No answer.
 *
 * A message from any other origin, or of any other shape, gets no answer and changes nothing.
 */
import { z } from 'zod';
import { extensionPairingCodeSchema } from '../contract.ts';
import type { OfferConfirmation } from '../contract.ts';
import type { PairOutcome, SendFailure, SendOutcome } from '../messages.ts';

const sitePairMessageSchema = z.strictObject({
  type: z.literal('floatline/pair'),
  version: z.literal(1),
  code: extensionPairingCodeSchema,
  expiresAt: z.iso.datetime({ offset: true }),
});

/** The code the site sent, or null when the message is not to be answered at all. */
export function pairingCodeFromSite(
  message: unknown,
  senderOrigin: string | undefined,
  siteOrigins: readonly string[],
): string | null {
  if (senderOrigin === undefined || !siteOrigins.includes(senderOrigin)) return null;
  const parsed = sitePairMessageSchema.safeParse(message);
  return parsed.success ? parsed.data.code : null;
}

export type SitePairAnswer =
  | { readonly type: 'floatline/paired'; readonly tokenId: string }
  | { readonly type: 'floatline/pair-failed'; readonly reason: string };

export function answerToSite(outcome: PairOutcome): SitePairAnswer {
  return outcome.paired
    ? { type: 'floatline/paired', tokenId: outcome.tokenId }
    : { type: 'floatline/pair-failed', reason: outcome.reason };
}

/** Reads one kind of message that names a sale: its order id, or null when it is not to be answered. */
function saleNamedIn(type: 'floatline/send-offer' | 'floatline/by-hand') {
  const schema = z.strictObject({
    type: z.literal(type),
    version: z.literal(1),
    orderId: z.uuid(),
  });
  return (
    message: unknown,
    senderOrigin: string | undefined,
    siteOrigins: readonly string[],
  ): string | null => {
    if (senderOrigin === undefined || !siteOrigins.includes(senderOrigin)) return null;
    const parsed = schema.safeParse(message);
    return parsed.success ? parsed.data.orderId : null;
  };
}

/** The sale the site asks to send. */
export const sendOrderFromSite = saleNamedIn('floatline/send-offer');
/** The sale the site asks about making by hand. */
export const byHandOrderFromSite = saleNamedIn('floatline/by-hand');

const siteLookSchema = z.strictObject({ type: z.literal('floatline/look'), version: z.literal(1) });

/** Whether the site asks the worker to look at Floatline now. */
export function isLookFromSite(
  message: unknown,
  senderOrigin: string | undefined,
  siteOrigins: readonly string[],
): boolean {
  return (
    senderOrigin !== undefined &&
    siteOrigins.includes(senderOrigin) &&
    siteLookSchema.safeParse(message).success
  );
}

/** The reasons the site and the extension agreed on (the site waits up to 45 seconds). */
export type SiteSendFailure =
  | 'not_connected'
  | 'steam_signed_out'
  | 'steam_other_account'
  | 'sale_not_to_send'
  | 'would_be_held'
  | 'already_sending'
  | 'steam_refused'
  | 'failed';

export type SiteSendAnswer =
  | {
      readonly type: 'floatline/offer-sent';
      readonly tradeOfferId: string;
      readonly confirmation: OfferConfirmation;
    }
  | { readonly type: 'floatline/offer-failed'; readonly reason: SiteSendFailure };

function siteReason(reason: SendFailure): SiteSendFailure {
  switch (reason) {
    case 'not_paired':
      return 'not_connected';
    // To the site one thing: Steam wants the seller at its own page in this browser.
    case 'steam_signed_out':
    case 'steam_ended':
      return 'steam_signed_out';
    case 'steam_other_account':
      return 'steam_other_account';
    case 'not_to_send':
    case 'not_a_trade_link':
      return 'sale_not_to_send';
    case 'steam_would_hold':
      return 'would_be_held';
    // The site's words for this offer no way to send by hand; those for `failed` do.
    case 'already_sent':
    case 'wait':
    case 'steam_unknown':
    case 'busy':
      return 'already_sending';
    case 'steam_refused':
      return 'steam_refused';
    case 'floatline_failed':
    case 'not_asked':
    case 'steam_unreadable':
    case 'steam_unavailable':
    case 'other_offer_open':
    case 'needs_click':
    case 'paused':
    case 'checks_failed':
      return 'failed';
  }
}

export function sendAnswerToSite(outcome: SendOutcome): SiteSendAnswer {
  if (outcome.state === 'sent') {
    return {
      type: 'floatline/offer-sent',
      tradeOfferId: outcome.tradeOfferId,
      confirmation: outcome.confirmation,
    };
  }
  // Steam could not be asked, and an earlier attempt may have made the offer: whatever stopped this
  // one, the site is to offer no way by hand.
  const mayBeOut = outcome.fallback === 'sent_offers' && outcome.reason !== 'other_offer_open';
  return {
    type: 'floatline/offer-failed',
    reason: mayBeOut ? 'already_sending' : siteReason(outcome.reason),
  };
}

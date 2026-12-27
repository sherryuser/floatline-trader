/**
 * What Steam's answer to sending an offer leaves open: one rule for the worker, which sends the offer
 * itself, and for the agent on Steam's own page, where the seller does.
 */

/** Said wherever an earlier try may have made the offer, until the sent offers have been read. */
export const MAY_BE_OUT = 'An offer for this sale may be out already. Look at your sent offers.';

/** Said of a sale tried before: the worker sends it again on the seller's press alone. */
export const TRIED_BEFORE = 'The last try did not go through. Press Send.';

/** Said where the worker canceled an offer of the seller's by itself. */
export const SALE_ENDED = 'Canceled an offer for a sale that ended.';

/** Steam's own sentence, as text and cut to a length a popup can show; null when it gave none. */
export function steamWords(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text === '' ? null : text.slice(0, 240);
}

/**
 * Whether Steam's answer to a send rules out that it made the offer. Few do, and only these are
 * taken to:
 *
 * - 401 and 403: the request was not carried out;
 * - Steam's words for its limit on open offers, which name themselves as the reason. Only at the start
 *   of its sentence: the buyer's name comes later in it, and says whatever the buyer likes.
 *
 * After anything else (a time-out, "Please try again later", an answer in another language) an
 * offer may be out, whatever the words say.
 */
export function rulesOfferOut(status: number, words: string | null): boolean {
  return (
    status === 401 ||
    status === 403 ||
    (words !== null && /^you have sent too many trade offers\b/i.test(words))
  );
}

/**
 * "Pause sending for 1 hour": the extension sends no offer by itself until then; the seller's own Send still does, and
 * canceling and following go on. **A pause leaves each sale time to be sent in**: one that would have too little after it
 * is not held back. It cannot open a browser that is closed, or wake a computer that sleeps.
 */
export const PAUSE_MS = 60 * 60_000;
/** What is left to send in, after a pause, for a sale to wait for its end. */
const LEFT_AFTER_MS = 30 * 60_000;
/**
 * A clock put right by a little does not end a pause just begun. One set back by more than has passed of it does; by less, it
 * lengthens the pause by as much, for nothing here tells that from time that has not passed yet.
 */
const CLOCK_MAY_MOVE_MS = 60_000;

/** What is left of the pause by the clock it was begun by; 0 where there is none, or no longer. */
function leftOf(until: string | null, now: Date): number {
  const left = until === null ? 0 : Date.parse(until) - now.getTime();
  return left > 0 && left <= PAUSE_MS + CLOCK_MAY_MOVE_MS ? left : 0;
}

/** Until when sending is paused; null where it is not, or no longer. */
export function pausedUntil(until: string | null, now: Date): string | null {
  return leftOf(until, now) > 0 ? until : null;
}

/**
 * Whether a sale's offer waits for the end of the pause; a sale with no time to send by does. `sendBy` is Floatline's time,
 * and this computer's clock may be wrong by hours: what is left to send in is counted by the true time, and what is left of
 * the pause by the clock it was begun by.
 */
export function waitsForPause(
  until: string | null,
  sendBy: string | null,
  now: Date,
  trueTime: Date,
): boolean {
  const left = leftOf(until, now);
  if (left === 0) return false;
  return sendBy === null || Date.parse(sendBy) - trueTime.getTime() - left > LEFT_AFTER_MS;
}

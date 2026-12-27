/**
 * The agent on Steam's sent offers page, in the page's own world. Asked to cancel one offer, it
 * calls Steam's own `CancelTradeOffer(id)`: Steam asks the seller in its own dialog and, if they
 * agree, cancels with its own request (`ActOnTradeOffer`). The agent watches that request's
 * outcome, and only for an offer it was asked about, and tells the panel. It never sends anything
 * to Steam itself and never reads the session id.
 */
import { sentOffersBridge } from './bridge.ts';

interface Deferred {
  done(callback: () => void): unknown;
  fail(callback: () => void): unknown;
}

function isDeferred(value: unknown): value is Deferred {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'done') === 'function' &&
    typeof Reflect.get(value, 'fail') === 'function'
  );
}

export function startSentOffersAgent(): void {
  const asked = new Set<string>();
  let watching = false;

  function watchCancels(): void {
    if (watching) return;
    const original: unknown = Reflect.get(window, 'ActOnTradeOffer');
    if (typeof original !== 'function') return;
    watching = true;
    Reflect.set(
      window,
      'ActOnTradeOffer',
      function watchedActOnTradeOffer(this: unknown, ...args: unknown[]) {
        const result: unknown = Reflect.apply(original, this, args);
        const [id, action] = args;
        const tradeOfferId = typeof id === 'string' || typeof id === 'number' ? String(id) : null;
        if (
          tradeOfferId !== null &&
          action === 'cancel' &&
          asked.has(tradeOfferId) &&
          isDeferred(result)
        ) {
          result.done(() => {
            sentOffersBridge.toPanel(window, { kind: 'cancelled', tradeOfferId });
          });
          result.fail(() => {
            sentOffersBridge.toPanel(window, { kind: 'cancel_failed', tradeOfferId });
          });
        }
        return result;
      },
    );
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const message = sentOffersBridge.openToAgent(event.data);
    if (message === null) return;
    // The one thing the panel asks for: cancel this offer.
    const cancel: unknown = Reflect.get(window, 'CancelTradeOffer');
    if (typeof cancel !== 'function') {
      sentOffersBridge.toPanel(window, {
        kind: 'cancel_failed',
        tradeOfferId: message.tradeOfferId,
      });
      return;
    }
    asked.add(message.tradeOfferId);
    watchCancels();
    Reflect.apply(cancel, window, [message.tradeOfferId]);
  });
}

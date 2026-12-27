/**
 * The agent on Steam's new trade offer page. It runs in the page's own world, because Steam keeps
 * the offer in page variables and acts through page functions, and it does nothing until the
 * panel tells it that this page is for a Floatline sale (`prepare`). Then it:
 *
 * - puts the sold copy in the offer with Steam's own `MoveItemToTrade`, and writes the message;
 * - reports what the page shows, as it changes, so the panel can draw the checks;
 * - stands in front of Steam's send (`GTradeStateManager.ConfirmTradeOffer`, which both Steam's
 *   "Make Offer" button and the panel's Send offer reach): it runs the checks on the page as it is
 *   at that moment and sends nothing when one fails. Otherwise it asks the panel, which asks the
 *   worker whether an offer for the sale may be out by now; only on the panel's `go` does Steam
 *   send, and the agent reads Steam's own answer: the offer's id and whether the Steam app must
 *   confirm it, or whether that answer rules out that an offer was made;
 * - or, told to hold because an offer for the sale may be out already, puts nothing in the offer and
 *   lets nothing be sent from this page, until it is told to prepare one after all.
 *
 * It never reads `g_sessionID`, a cookie or anything of the seller's login, and never sends
 * anything anywhere itself: Steam's page does the sending, with Steam's own request.
 */
import { allPass, checkOffer } from '../../sale/checks.ts';
import type { ExpectedOffer } from '../../sale/checks.ts';
import { rulesOfferOut, steamWords } from '../../sale/send-answer.ts';
import { field } from '../shape.ts';
import { tradeOfferBridge } from './bridge.ts';
import type { ToPanel } from './bridge.ts';
import { createChain } from './chain.ts';
import type { Chain } from './chain.ts';
import { observeTradeOffer, readSendAnswer } from './observe.ts';

const ITEM_WAIT_MS = 30_000;
const POLL_MS = 300;

interface Deferred {
  done(callback: (...args: unknown[]) => void): unknown;
  fail(callback: (...args: unknown[]) => void): unknown;
}

function isDeferred(value: unknown): value is Deferred {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'done') === 'function' &&
    typeof Reflect.get(value, 'fail') === 'function'
  );
}

function pageFunction(name: string): ((...args: unknown[]) => unknown) | null {
  const value: unknown = Reflect.get(window, name);
  return typeof value === 'function'
    ? (...args: unknown[]): unknown => {
        const result: unknown = Reflect.apply(value, window, args);
        return result;
      }
    : null;
}

function post(message: ToPanel): void {
  tradeOfferBridge.toPanel(window, message);
}

function itemElement(assetId: string): HTMLElement | null {
  return document.getElementById(`item730_2_${assetId}`);
}

/**
 * Whether Steam's error rules out that it made the offer. Steam's page sends with jQuery, which gives
 * the request itself: its status, and the text of the answer, where Steam's own sentence is.
 */
function errorRulesOfferOut(request: unknown): boolean {
  const status = field(request, 'status');
  const body = field(request, 'responseText');
  let answer: unknown;
  try {
    answer = typeof body === 'string' ? JSON.parse(body) : undefined;
  } catch {
    // Not JSON: no sentence of Steam's to go by.
  }
  return rulesOfferOut(
    typeof status === 'number' ? status : 0,
    steamWords(field(answer, 'strError')),
  );
}

/** As Steam's page is told of a send Steam refused, in the words it then shows the seller. */
const NOT_SENT = {
  status: 0,
  responseText: JSON.stringify({ strError: 'Not sent. The Floatline panel says why.' }),
};

function stop(chain: Chain): void {
  chain.settle('fail', [NOT_SENT, 'error', '']);
}

type ItemState = 'adding' | 'in_offer' | 'not_found';

export function startTradeOfferAgent(): void {
  let expected: ExpectedOffer | null = null;
  let itemState: ItemState = 'adding';
  let lastPosted = '';
  let guarded = false;
  /** An offer for this sale may be out already, or on its way: whatever is pressed here, nothing is sent. */
  let held = false;
  /** Steam's own send, pressed and held until the panel says whether it goes. */
  let waiting: { readonly send: () => void; readonly stop: () => void } | null = null;

  function postObservation(): void {
    const observation = observeTradeOffer(window, document);
    if (expected !== null && itemState !== 'not_found') {
      const assetId = expected.assetId;
      itemState = observation.mine.some((asset) => asset.assetid === assetId)
        ? 'in_offer'
        : itemState;
    }
    const text = JSON.stringify([observation, itemState]);
    if (text === lastPosted) return;
    lastPosted = text;
    post({
      kind: 'observed',
      observation: { ...observation, mine: [...observation.mine], theirs: [...observation.theirs] },
      item: itemState,
    });
  }

  async function addItem(assetId: string): Promise<void> {
    const already = observeTradeOffer(window, document).mine.some((a) => a.assetid === assetId);
    if (already) {
      itemState = 'in_offer';
      return;
    }
    if (itemElement(assetId) === null) {
      // Show the seller's tradable CS2 inventory, as choosing it in Steam's menu does.
      const userYou: unknown = Reflect.get(window, 'UserYou');
      pageFunction('TradePageSelectInventory')?.(userYou, 730, '2');
    }
    const started = Date.now();
    while (itemElement(assetId) === null && Date.now() - started < ITEM_WAIT_MS) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    const element = itemElement(assetId);
    if (element === null) {
      itemState = 'not_found';
      return;
    }
    pageFunction('MoveItemToTrade')?.(element);
  }

  function writeMessage(message: string): void {
    const note = document.getElementById('trade_offer_note');
    if (!(note instanceof HTMLTextAreaElement)) return;
    note.value = message;
    note.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function guardSending(): void {
    if (guarded) return;
    const manager: unknown = Reflect.get(window, 'GTradeStateManager');
    if (typeof manager !== 'object' || manager === null) return;
    const original: unknown = Reflect.get(manager, 'ConfirmTradeOffer');
    if (typeof original !== 'function') return;
    guarded = true;
    Reflect.set(
      manager,
      'ConfirmTradeOffer',
      function guardedConfirm(this: unknown, ...args: unknown[]): unknown {
        // Steam's page chains on what it gets, whatever comes of the press (`chain.ts`).
        const chain = createChain();
        if (held) {
          post({ kind: 'holding' });
          stop(chain);
          return chain.promise;
        }
        if (expected === null) {
          const untouched: unknown = Reflect.apply(original, this, args);
          return untouched;
        }
        const outcomes = checkOffer(observeTradeOffer(window, document), expected);
        if (!allPass(outcomes)) {
          post({ kind: 'blocked', outcomes: [...outcomes], letGo: false });
          stop(chain);
          return chain.promise;
        }
        waiting?.stop();
        const offer = expected;
        waiting = {
          send: () => {
            send(offer, chain, () => {
              const result: unknown = Reflect.apply(original, this, args);
              return result;
            });
          },
          stop: () => {
            stop(chain);
          },
        };
        post({ kind: 'ready_to_send' });
        return chain.promise;
      },
    );
  }

  /** Let go: the checks once more, on the page as it is now, then Steam's own request. */
  function send(offer: ExpectedOffer, chain: Chain, ask: () => unknown): void {
    const observation = observeTradeOffer(window, document);
    const outcomes = checkOffer(observation, offer);
    if (!allPass(outcomes)) {
      post({ kind: 'blocked', outcomes: [...outcomes], letGo: true });
      stop(chain);
      return;
    }
    const result = ask();
    if (!isDeferred(result)) {
      // Steam's page sends some other way now: what comes of it is not told here.
      post({ kind: 'send_failed', ruledOut: false });
      chain.settle('done', [result]);
      return;
    }
    result.done((...args) => {
      const answer = readSendAnswer(args[0]);
      if (answer.state === 'sent') {
        post({
          kind: 'sent',
          tradeOfferId: answer.tradeOfferId,
          confirmation: answer.confirmation,
          observation: {
            ...observation,
            mine: [...observation.mine],
            theirs: [...observation.theirs],
          },
        });
      } else {
        post({ kind: 'send_failed', ruledOut: false });
      }
      chain.settle('done', args);
    });
    result.fail((...args) => {
      post({ kind: 'send_failed', ruledOut: errorRulesOfferOut(args[0]) });
      chain.settle('fail', args);
    });
  }

  function pressSend(): void {
    if (document.getElementById('trade_confirm_captchaentry') !== null) {
      post({ kind: 'captcha' });
      return;
    }
    const userYou: unknown = Reflect.get(window, 'UserYou');
    const ready =
      typeof userYou === 'object' && userYou !== null && Reflect.get(userYou, 'bReady') === true;
    if (!ready) pageFunction('ToggleReady')?.(true);
    pageFunction('ConfirmTradeOffer')?.();
  }

  /** The panel's word on the send that waits: it goes, or it does not. Only the newest one waits. */
  function decided(goes: boolean): void {
    const press = waiting;
    waiting = null;
    if (goes) press?.send();
    else press?.stop();
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const message = tradeOfferBridge.openToAgent(event.data);
    if (message === null) return;
    switch (message.kind) {
      case 'prepare': {
        if (expected !== null) {
          lastPosted = '';
          postObservation();
          return;
        }
        expected = message.expected;
        held = false;
        guardSending();
        writeMessage(message.message);
        void addItem(message.expected.assetId).then(postObservation);
        setInterval(postObservation, POLL_MS);
        postObservation();
        return;
      }
      case 'send':
        pressSend();
        return;
      case 'go':
      case 'stay':
        decided(message.kind === 'go');
        return;
      case 'hold':
        held = true;
        guardSending();
        if (guarded) post({ kind: 'holding' });
        return;
    }
  });
}

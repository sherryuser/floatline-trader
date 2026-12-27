/**
 * The panel on Steam's new trade offer page. It asks the background worker whether this page is
 * for one of the seller's Floatline sales; if not, it does nothing at all. If so, it tells the
 * agent in the page to prepare the offer and draws the checks as the page changes. When the seller
 * sends, it asks the worker once more, since the page may have been open for long; lets the agent go;
 * tells the worker what came of it; and reports the offer's number to Floatline through the worker.
 */
import { ask } from '../../ask.ts';
import type { ExtensionSaleToSend, SellerSale, Wear } from '../../contract.ts';
import type { ByHandEnd } from '../../messages.ts';
import { accountIdOfSteamId, offerMessage } from '../../sale/checks.ts';
import type { TradeOfferObservation } from '../../sale/checks.ts';
import { MAY_BE_OUT } from '../../sale/send-answer.ts';
import { tickCountdowns } from '../../ui/components.ts';
import { formatFloat } from '../../ui/format.ts';
import { createStage } from '../../ui/redraw.ts';
import { addBundledFonts, createShadowHost } from '../shadow.ts';
import { createClickGate, holdSteamButton, watchTrustedClicks } from '../trusted-clicks.ts';
import { field, STEAM_NUMBER } from '../shape.ts';
import { tradeOfferBridge } from './bridge.ts';
import css from './panel.css?inline';
import { renderHeldPanel, renderTradePanel } from './panel-view.ts';
import type { PanelPhase } from './panel-view.ts';

const HOST_ID = 'floatline-trade-offer-panel';
/** Steam's own Make Offer button. */
const STEAM_SEND_BUTTON_ID = 'trade_confirmbtn';
const HIGHLIGHT_ID = 'floatline-sold-item-highlight';

/** The wear's dot beside the float, in the tokens' own colors: Steam's page has none of our variables. */
const WEAR_COLORS: Readonly<Record<Wear, string>> = {
  FN: '#3fae78',
  MW: '#8db04a',
  FT: '#d2b13e',
  WW: '#d77d37',
  BS: '#d24a43',
};

/** The sold item's float, on it in Steam's own offer area: which one it is, where the seller has two alike. */
function tagSoldItem(assetId: string, { float, wear }: SellerSale): void {
  document.getElementById(HIGHLIGHT_ID)?.remove();
  const style = document.createElement('style');
  style.id = HIGHLIGHT_ID;
  const dot =
    wear === null
      ? ''
      : `radial-gradient(circle at 7.5px 50%, ${WEAR_COLORS[wear]} 2.5px, transparent 3px), `;
  const words = float === null ? 'Sold' : formatFloat(float, 4);
  style.textContent = `
#your_slots #item730_2_${CSS.escape(assetId)}::after { content: '${words}'; position: absolute; left: 4px; bottom: 4px; z-index: 5; height: 17px; padding: 0 5px 0 ${wear === null ? '5' : '14'}px; box-sizing: border-box; border-radius: 5px; border: 1px solid rgb(255 207 107 / 0.25); background: ${dot}rgb(12 9 7 / 0.88); font: 600 10.5px/15px 'Geist Mono', ui-monospace, monospace; color: #f7efe6; }`;
  document.head.append(style);
}

function placeHost(host: HTMLElement): void {
  const main = document.getElementById('mainContent');
  if (main !== null) main.prepend(host);
  else document.body.prepend(host);
}

/** Between two questions about an offer the worker is at. */
const ASK_AGAIN_MS = 2_000;

interface PageSale {
  readonly sale: ExtensionSaleToSend;
  /** Why nothing may be sent from this page; null when it may. */
  readonly notNow: string | null;
  /** The worker is at this offer now, and that is why. */
  readonly atWork: boolean;
}

/** No sale waits for an offer from this page; or, where Floatline could not say, why, and whether it may soon. */
interface NoSale {
  readonly sale: null;
  readonly notNow: string | null;
  readonly again: boolean;
}

/** The sale this page is for. */
async function askForSale(): Promise<PageSale | NoSale> {
  const answer: unknown = await ask({ kind: 'trade_page_sale', pageUrl: location.href });
  const sale = field(answer, 'sale');
  const problem = field(answer, 'notNow');
  const message = field(problem, 'message');
  const notNow = typeof message === 'string' ? message : null;
  // The worker's answer, read as lightly as serves: the fields the panel acts on, checked.
  if (!isSaleToPrepare(sale)) {
    return { sale: null, notNow, again: field(problem, 'retry') === true };
  }
  return { sale, notNow, atWork: field(answer, 'atWork') === true };
}

/** The extension was updated or turned off under this page. */
const NO_ANSWER = 'The extension did not answer. Reload this page, then send.';

/**
 * Asks again for as long as the worker is at the offer, or Floatline does not say. The sale once this page may send it;
 * null when it may not, or once `isOver`: the seller has gone on by another press.
 */
async function whenFree(
  say: (why: string) => void,
  isOver: () => boolean = () => false,
): Promise<ExtensionSaleToSend | null> {
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
    if (isOver()) return null;
    const next = await askForSale().catch(() => null);
    if (isOver()) return null;
    if (next === null) {
      say(NO_ANSWER);
      return null;
    }
    if (next.sale === null) {
      say(next.notNow ?? 'Floatline no longer waits for this offer. Look at your sent offers.');
      if (!next.again) return null;
      continue;
    }
    if (next.notNow === null) return next.sale;
    say(next.notNow);
    if (!next.atWork) return null;
  }
}

async function start(): Promise<void> {
  const first = await askForSale();
  if (first.sale === null) return;
  if (first.notNow === null) {
    run(first.sale);
    return;
  }
  const held = hold(first.sale, first.notNow);
  if (!first.atWork) return;
  const sale = await whenFree(held.say);
  if (sale === null) return;
  held.letGo();
  run(sale);
}

function isSaleToPrepare(value: unknown): value is ExtensionSaleToSend {
  const assetIds = field(value, 'assetIds');
  const sale = field(value, 'sale');
  return (
    typeof field(value, 'orderId') === 'string' &&
    typeof field(value, 'sendBy') === 'string' &&
    typeof field(value, 'partnerAccountId') === 'number' &&
    Array.isArray(assetIds) &&
    assetIds.length === 1 &&
    STEAM_NUMBER.test(String(assetIds[0])) &&
    typeof field(sale, 'reference') === 'string' &&
    typeof field(field(sale, 'payout'), 'amount') === 'string'
  );
}

/** Steam's page is for a sale whose offer may be out already, or on its way: nothing is prepared or sent here. */
function hold(
  sale: ExtensionSaleToSend,
  why: string,
): { readonly say: (why: string) => void; readonly letGo: () => void } {
  addBundledFonts(document);
  const { host, root } = createShadowHost(document, HOST_ID, css);
  placeHost(host);
  const mount = document.createElement('div');
  root.append(mount);
  const stage = createStage(mount);
  const say = (words: string) => {
    stage.draw(() => renderHeldPanel(sale, words));
  };
  say(why);
  const askToHold = () => {
    tradeOfferBridge.toAgent(window, { kind: 'hold' });
  };
  // The agent may start after this script, and Steam's own send after both: until it stands guard.
  const retry = setInterval(askToHold, 500);
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (tradeOfferBridge.openToPanel(event.data)?.kind === 'holding') clearInterval(retry);
  });
  askToHold();
  return {
    say,
    letGo: () => {
      clearInterval(retry);
    },
  };
}

/** The seller's send on this page: with the worker, then with Steam. One at a time. */
type Attempt =
  | { readonly state: 'none' }
  | { readonly state: 'asking' }
  | { readonly state: 'with_steam'; readonly startedAt: string };

function run(sale: ExtensionSaleToSend): void {
  const assetId = sale.assetIds[0];
  if (assetId === undefined) return;
  addBundledFonts(document);
  const { host, root } = createShadowHost(document, HOST_ID, css);
  placeHost(host);
  tagSoldItem(assetId, sale.sale);

  const mount = document.createElement('div');
  root.append(mount);
  const stage = createStage(mount);
  let phase: PanelPhase = { phase: 'waiting' };
  let attempt: Attempt = { state: 'none' };
  /** How often the seller has pressed send here. */
  let presses = 0;
  /** What the page last showed. */
  let seen: TradeOfferObservation | null = null;
  // Steam's own Make Offer, held by reference now: a click counts only on this very node.
  const sendGate = createClickGate();
  const steamSend = document.getElementById(STEAM_SEND_BUTTON_ID);
  if (steamSend !== null) {
    watchTrustedClicks(window, holdSteamButton(steamSend, 'onclick'), () => {
      sendGate.record();
    });
  }

  const draw = () => {
    stage.draw(() =>
      renderTradePanel(sale, phase, new Date(), (event) => {
        // Only the seller's own click sends, and it is what lets Steam's answer be reported.
        if (!event.isTrusted) return;
        sendGate.record();
        tradeOfferBridge.toAgent(window, { kind: 'send' });
      }),
    );
  };

  const prepare = () => {
    tradeOfferBridge.toAgent(window, {
      kind: 'prepare',
      expected: {
        partnerAccountId: sale.partnerAccountId,
        assetId,
        reference: sale.sale.reference,
      },
      message: offerMessage(sale.sale.reference),
    });
  };

  // The agent may start after this script: ask again until it answers.
  const retry = setInterval(prepare, 500);
  prepare();

  /** The agent stands ready to send: the worker's word first, and the attempt written down there. */
  const askToGo = () => {
    presses += 1;
    attempt = { state: 'asking' };
    phase = { phase: 'sending' };
    const stay = (why: PanelPhase) => {
      attempt = { state: 'none' };
      phase = why;
      tradeOfferBridge.toAgent(window, { kind: 'stay' });
    };
    const notNow = (message: string) => {
      stay({ phase: 'not_now', message, observation: seen });
    };
    void ask({ kind: 'by_hand_start', orderId: sale.orderId })
      .then(
        (answer) => {
          if (answer.state === 'go') {
            attempt = { state: 'with_steam', startedAt: answer.startedAt };
            tradeOfferBridge.toAgent(window, { kind: 'go' });
          } else if (answer.fallback === 'sent_offers') {
            stay({ phase: 'held', message: answer.problem.message });
            if (answer.atWork) void sendsOnceFree();
          } else notNow(`${answer.problem.message} Nothing was sent.`);
        },
        () => {
          notNow(NO_ANSWER);
        },
      )
      .then(draw);
  };

  /** Another press is sending this offer: when that came to nothing, this page may send it after all. */
  const sendsOnceFree = async () => {
    const press = presses;
    const free = await whenFree(
      (message) => {
        phase = { phase: 'held', message };
        draw();
      },
      () => press !== presses,
    );
    if (free === null) return;
    phase = { phase: 'not_now', message: 'It did not go out. Send it here.', observation: seen };
    draw();
  };

  /** What came of the send, told to the worker; false when there was none for the page to speak of. */
  const ended = (end: ByHandEnd): boolean => {
    if (attempt.state !== 'with_steam') return false;
    const { startedAt } = attempt;
    attempt = { state: 'none' };
    // Lost, the worker takes the end for unknown: it wrote the attempt down before it began.
    void ask({ kind: 'by_hand_end', orderId: sale.orderId, startedAt, end });
    return true;
  };

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const message = tradeOfferBridge.openToPanel(event.data);
    if (message === null) return;
    switch (message.kind) {
      case 'observed':
        clearInterval(retry);
        seen = message.observation;
        if (
          phase.phase === 'waiting' ||
          phase.phase === 'checking' ||
          phase.phase === 'blocked' ||
          phase.phase === 'captcha' ||
          phase.phase === 'not_now'
        ) {
          phase = { phase: 'checking', observation: message.observation, item: message.item };
        }
        break;
      case 'blocked':
        // The page changed between the press and the worker's word: that attempt sent nothing.
        if (message.letGo) ended({ state: 'none_made' });
        phase = { phase: 'blocked', outcomes: message.outcomes, observation: seen };
        break;
      case 'holding':
        break;
      case 'captcha':
        phase = { phase: 'captcha', observation: seen };
        break;
      case 'ready_to_send':
        // Pressed again while the worker is asked: its word is for whichever press waits last.
        if (attempt.state === 'asking') return;
        // Only the seller's own click sends: on the panel's button, or on Steam's own.
        if (attempt.state === 'none' && sendGate.take()) {
          askToGo();
          break;
        }
        tradeOfferBridge.toAgent(window, { kind: 'stay' });
        if (attempt.state === 'with_steam') return;
        phase = { phase: 'not_now', message: 'Press Send offer here.', observation: seen };
        break;
      case 'send_failed':
        if (!ended({ state: message.ruledOut ? 'none_made' : 'unknown' })) return;
        phase = message.ruledOut ? { phase: 'refused' } : { phase: 'held', message: MAY_BE_OUT };
        break;
      case 'sent': {
        if (!ended({ state: 'sent', tradeOfferId: message.tradeOfferId })) {
          phase = { phase: 'unconfirmed_send' };
          break;
        }
        const partnerAccountId =
          message.observation.partnerSteamId === null
            ? null
            : accountIdOfSteamId(message.observation.partnerSteamId);
        const confirmation = message.confirmation;
        if (partnerAccountId === null) {
          phase = { phase: 'report_refused', message: 'Steam’s page did not name the partner.' };
          break;
        }
        phase = { phase: 'reporting' };
        void ask({
          kind: 'report_offer',
          orderId: sale.orderId,
          body: {
            tradeOfferId: message.tradeOfferId,
            partnerAccountId,
            assetIds: message.observation.mine.map((asset) => asset.assetid),
            confirmation,
          },
        }).then((outcome) => {
          switch (outcome.state) {
            case 'reported':
            case 'replayed':
              phase = { phase: 'reported', confirmation, replayed: outcome.state === 'replayed' };
              break;
            case 'queued':
              phase = { phase: 'queued', confirmation };
              break;
            case 'refused':
              phase = { phase: 'report_refused', message: outcome.problem.message };
              break;
          }
          draw();
        });
        break;
      }
    }
    draw();
  });

  setInterval(() => {
    if (!stage.isPressed()) tickCountdowns(root, new Date());
  }, 1000);
  draw();
}

void start();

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

async function start(): Promise<void> {
  const answer: unknown = await ask({ kind: 'trade_page_sale', pageUrl: location.href });
  const sale = field(answer, 'sale');
  // The worker's answer, read as lightly as serves: the fields the panel acts on, checked.
  if (!isSaleToPrepare(sale)) return;
  const notNow = field(field(answer, 'notNow'), 'message');
  if (typeof notNow === 'string') hold(sale, notNow);
  else run(sale);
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

/** Steam's page is for a sale whose offer may be out already: nothing is prepared or sent here. */
function hold(sale: ExtensionSaleToSend, why: string): void {
  addBundledFonts(document);
  const { host, root } = createShadowHost(document, HOST_ID, css);
  placeHost(host);
  root.append(renderHeldPanel(sale, why));
  const ask = () => {
    tradeOfferBridge.toAgent(window, { kind: 'hold' });
  };
  // The agent may start after this script, and Steam's own send after both: until it stands guard.
  const retry = setInterval(ask, 500);
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (tradeOfferBridge.openToPanel(event.data)?.kind === 'holding') clearInterval(retry);
  });
  ask();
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
          } else notNow(`${answer.problem.message} Nothing was sent.`);
        },
        () => {
          // The extension was updated or turned off under this page.
          notNow('The extension did not answer. Reload this page, then send.');
        },
      )
      .then(draw);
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

/**
 * On Steam's sent offers page: marks the offers that belong to the seller's Floatline sales and
 * need something from them. An offer the buyer did not accept in time gets one button that runs
 * Steam's own cancel (Steam asks the seller to confirm it); once Steam says it is cancelled, the
 * extension tells Floatline so. An offer Steam still holds for the app's confirmation gets a
 * reminder. Every other offer on the page is left alone.
 */
import { ask } from '../../ask.ts';
import type { CancelTarget } from '../../messages.ts';
import { medallion } from '../../ui/components.ts';
import { h } from '../../ui/dom.ts';
import css from '../trade-offer/panel.css?inline';
import { addBundledFonts, createShadowHost } from '../shadow.ts';
import { createClickGate, holdSteamButton, watchTrustedClicks } from '../trusted-clicks.ts';
import { sentOffersBridge } from './bridge.ts';
import { readSentOffers } from './page.ts';
import type { SentOffer } from './page.ts';

type CancelPhase =
  | { readonly phase: 'ready' }
  | { readonly phase: 'reporting' }
  | { readonly phase: 'reported' }
  | { readonly phase: 'queued' }
  | { readonly phase: 'refused'; readonly message: string }
  | { readonly phase: 'steam_failed' }
  /** The page said the offer was cancelled, but not after the seller's own click. */
  | { readonly phase: 'unconfirmed' };

function box(reference: string, ...children: (HTMLElement | null)[]): HTMLElement {
  return h(
    'section',
    { class: 'panel compact', attrs: { 'aria-label': `Floatline sale ${reference}` } },
    h(
      'div',
      { class: 'panel-top' },
      medallion(28, 8),
      h('div', { class: 'panel-title-block' }, ...children),
    ),
  );
}

export function renderCancelBox(
  target: CancelTarget,
  phase: CancelPhase,
  onCancel: (event: Event) => void,
): HTMLElement {
  const title = h(
    'div',
    { class: 'panel-title' },
    `Floatline sale ${target.reference}: cancel this offer`,
  );
  let text: string;
  let button: HTMLElement | null = null;
  switch (phase.phase) {
    case 'ready':
      text =
        'The buyer did not accept in time. Cancel this offer in Steam; Floatline releases the buyer’s money once it sees the item still in your inventory. Telling Floatline it is canceled is your word: should the offer still be accepted, a person at Floatline looks at it.';
      button = h(
        'button',
        {
          class: 'ext-button send',
          attrs: { type: 'button', 'data-testid': 'cancel-offer' },
          on: { click: onCancel },
        },
        'Cancel this offer',
      );
      break;
    case 'reporting':
      text = 'Steam canceled the offer. Telling Floatline…';
      break;
    case 'reported':
      text = 'Steam canceled the offer, and Floatline has been told.';
      break;
    case 'queued':
      text =
        'Steam canceled the offer. Floatline cannot be reached right now; the extension will tell it as soon as it can.';
      break;
    case 'refused':
      text = `Steam canceled the offer, but Floatline did not take the report: ${phase.message}`;
      break;
    case 'unconfirmed':
      text =
        'Steam’s page said this offer was canceled, but not after your own click, so Floatline was told nothing. If you did cancel it, say so on Floatline.';
      break;
    case 'steam_failed':
      text = 'Steam did not cancel the offer, so nothing was reported. Try again in a moment.';
      button = h(
        'button',
        {
          class: 'ext-button send',
          attrs: { type: 'button', 'data-testid': 'cancel-offer' },
          on: { click: onCancel },
        },
        'Cancel this offer',
      );
      break;
  }
  return box(
    target.reference,
    title,
    h('div', { class: 'panel-sub', attrs: { role: 'status' } }, text),
    button === null ? null : h('div', { class: 'compact-actions' }, button),
  );
}

export function renderConfirmReminder(reference: string): HTMLElement {
  return box(
    reference,
    h('div', { class: 'panel-title' }, `Floatline sale ${reference}: confirm this offer`),
    h(
      'div',
      { class: 'panel-sub' },
      'Steam still waits for you to confirm this offer in the Steam Mobile app. The buyer cannot accept it until you do.',
    ),
  );
}

function mountIn(offer: SentOffer, id: string): ShadowRoot {
  const { host, root } = createShadowHost(document, id, css);
  host.style.display = 'block';
  host.style.margin = '8px 0';
  const header = offer.element.querySelector('.tradeoffer_header');
  if (header !== null) header.after(host);
  else offer.element.prepend(host);
  return root;
}

async function start(): Promise<void> {
  const state = await ask({ kind: 'sent_offers_page' });
  const offers = readSentOffers(document);
  if (offers.length === 0) return;
  const needed =
    offers.some((offer) =>
      state.cancel.some((target) => target.tradeOfferId === offer.tradeOfferId),
    ) ||
    offers.some((offer) =>
      state.awaitingConfirmation.some((item) => item.tradeOfferId === offer.tradeOfferId),
    );
  if (!needed) return;
  addBundledFonts(document);

  for (const offer of offers) {
    const target = state.cancel.find((item) => item.tradeOfferId === offer.tradeOfferId);
    if (target !== undefined && offer.cancellable) {
      const root = mountIn(offer, `floatline-cancel-${offer.tradeOfferId}`);
      const mount = h('div');
      root.append(mount);
      // A cancel is reported only after the seller's own click on this box's button or on
      // Steam's own cancel link of this very offer, held by reference from now on.
      const gate = createClickGate();
      if (offer.cancelLink !== null) {
        watchTrustedClicks(window, holdSteamButton(offer.cancelLink, 'href'), () => {
          gate.record();
        });
      }
      const draw = (phase: CancelPhase) => {
        mount.replaceChildren(
          renderCancelBox(target, phase, (event) => {
            if (!event.isTrusted) return;
            gate.record();
            sentOffersBridge.toAgent(window, { kind: 'cancel', tradeOfferId: target.tradeOfferId });
          }),
        );
      };
      draw({ phase: 'ready' });
      window.addEventListener('message', (event) => {
        if (event.source !== window) return;
        const message = sentOffersBridge.openToPanel(event.data);
        if (message?.tradeOfferId !== target.tradeOfferId) return;
        switch (message.kind) {
          case 'cancel_failed':
            draw({ phase: 'steam_failed' });
            return;
          case 'cancelled':
            if (!gate.take()) {
              draw({ phase: 'unconfirmed' });
              return;
            }
            draw({ phase: 'reporting' });
            void ask({
              kind: 'report_cancelled',
              orderId: target.orderId,
              tradeOfferId: target.tradeOfferId,
            }).then((outcome) => {
              switch (outcome.state) {
                case 'reported':
                case 'replayed':
                  draw({ phase: 'reported' });
                  return;
                case 'queued':
                  draw({ phase: 'queued' });
                  return;
                case 'refused':
                  draw({ phase: 'refused', message: outcome.problem.message });
                  return;
              }
            });
            return;
        }
      });
      continue;
    }
    const awaiting = state.awaitingConfirmation.find(
      (item) => item.tradeOfferId === offer.tradeOfferId,
    );
    if (awaiting !== undefined && offer.awaitingMobileConfirmation) {
      const root = mountIn(offer, `floatline-confirm-${offer.tradeOfferId}`);
      root.append(renderConfirmReminder(awaiting.reference));
    }
  }
}

void start();

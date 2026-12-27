/** The gold panel on Steam's trade offer page, drawn from the sale and what the page shows. */
import type { ExtensionSaleToSend } from '../../contract.ts';
import { checkOffer, CHECK_ORDER } from '../../sale/checks.ts';
import type { CheckId, CheckOutcome, TradeOfferObservation } from '../../sale/checks.ts';
import { chip, dot, icon, logo } from '../../ui/components.ts';
import { h } from '../../ui/dom.ts';
import { formatCountdown, formatFloat, formatMoney } from '../../ui/format.ts';

/** Where the offer stands, as the panel tells it. */
export type PanelPhase =
  | { readonly phase: 'waiting' }
  | {
      readonly phase: 'checking';
      readonly observation: TradeOfferObservation;
      readonly item: 'adding' | 'in_offer' | 'not_found';
    }
  | {
      readonly phase: 'blocked';
      readonly outcomes: readonly CheckOutcome[];
      readonly observation: TradeOfferObservation | null;
    }
  | { readonly phase: 'captcha'; readonly observation: TradeOfferObservation | null }
  /** Send was pressed: the worker is asked, then Steam. */
  | { readonly phase: 'sending' }
  /** The worker said no before anything was sent, and trying again may help. */
  | {
      readonly phase: 'not_now';
      readonly message: string;
      readonly observation: TradeOfferObservation | null;
    }
  /** An offer for the sale may be out: nothing more is sent here, and the sent offers say. */
  | { readonly phase: 'held'; readonly message: string }
  | { readonly phase: 'reporting' }
  | {
      readonly phase: 'reported';
      readonly confirmation: 'mobile' | 'email' | 'none';
      readonly replayed: boolean;
    }
  | { readonly phase: 'queued'; readonly confirmation: 'mobile' | 'email' | 'none' }
  | { readonly phase: 'report_refused'; readonly message: string }
  /** Steam's answer rules out that it made an offer. */
  | { readonly phase: 'refused' }
  /** The page said an offer was sent, but not after the seller's own click: nothing reported. */
  | { readonly phase: 'unconfirmed_send' };

/** What each check found, where it passed. */
function passed(id: CheckId, sale: ExtensionSaleToSend, seen: TradeOfferObservation): string {
  const { reference, float, payout } = sale.sale;
  switch (id) {
    case 'partner':
      return seen.partnerName === null
        ? 'The buyer, from their trade link'
        : `Buyer ${seen.partnerName}, from their trade link`;
    case 'item':
      return float === null ? 'The sold skin' : `The sold skin, float ${formatFloat(float, 6)}`;
    case 'nothing_else':
      return `Nothing else. You get ${formatMoney(payout)} on Floatline`;
    case 'message':
      return `Message tagged ${reference}`;
    case 'no_hold':
      return 'No trade hold';
  }
}

function checkLine(
  outcome: CheckOutcome,
  sale: ExtensionSaleToSend,
  seen: TradeOfferObservation,
): HTMLElement {
  const fails = outcome.state === 'fail';
  return h(
    'li',
    { class: 'check', attrs: { 'data-check': outcome.id, 'data-state': outcome.state } },
    icon(fails ? 'danger' : 'check', 16),
    h('span', {}, fails ? outcome.why : passed(outcome.id, sale, seen)),
  );
}

function expectedOf(sale: ExtensionSaleToSend) {
  return {
    partnerAccountId: sale.partnerAccountId,
    assetId: sale.assetIds[0] ?? '',
    reference: sale.sale.reference,
  };
}

function itemOutcome(
  item: 'adding' | 'in_offer' | 'not_found',
  fromChecks: CheckOutcome,
): CheckOutcome {
  switch (item) {
    case 'adding':
      return fromChecks.state === 'pass'
        ? fromChecks
        : { id: 'item', state: 'fail', why: 'Adding the sold item to the offer…' };
    case 'not_found':
      return fromChecks.state === 'pass'
        ? fromChecks
        : {
            id: 'item',
            state: 'fail',
            why: 'The sold item is not in your tradable inventory under the id Floatline has.',
          };
    case 'in_offer':
      return fromChecks;
  }
}

function note(text: string, tone: 'gold' | 'coral' | 'mint'): HTMLElement {
  return h('div', { class: 'note', attrs: { 'data-tone': tone, role: 'status' } }, text);
}

function confirmText(confirmation: 'mobile' | 'email' | 'none'): string {
  switch (confirmation) {
    case 'mobile':
      return ' Now confirm it in the Steam Mobile app: until then Steam does not show it to the buyer.';
    case 'email':
      return ' Now confirm it from the email Steam sent you: until then Steam does not show it to the buyer.';
    case 'none':
      return '';
  }
}

/** The panel in its two parts: what the sale is and how its offer stands, and what is left to do at its side. */
function panel(
  sale: ExtensionSaleToSend,
  phase: PanelPhase['phase'],
  main: readonly (HTMLElement | null)[],
  side: readonly (HTMLElement | null)[],
): HTMLElement {
  const title = `Floatline sale ${sale.sale.reference}`;
  return h(
    'section',
    { class: 'panel', attrs: { 'aria-label': title, 'data-phase': phase } },
    h(
      'div',
      { class: 'panel-main' },
      h(
        'div',
        { class: 'panel-top' },
        logo(20),
        h('span', { class: 'panel-title' }, title),
        chip('mint', dot(), 'Built by Floatline'),
      ),
      ...main,
    ),
    h('div', { class: 'panel-side' }, ...side),
  );
}

/** Steam's sent offers; Steam sends `/my/` to the signed-in seller's own profile. */
const SENT_OFFERS_URL = 'https://steamcommunity.com/my/tradeoffers/sent/';

/** In place of the panel, when an offer for the sale may be out already: why, and where to look. */
export function renderHeldPanel(sale: ExtensionSaleToSend, why: string): HTMLElement {
  return panel(
    sale,
    'held',
    [h('p', { class: 'panel-words' }, why)],
    [
      h(
        'a',
        {
          class: 'ext-button',
          attrs: { 'data-kind': 'outline', 'data-testid': 'panel-offers', href: SENT_OFFERS_URL },
        },
        'Open offers',
      ),
    ],
  );
}

export function renderTradePanel(
  sale: ExtensionSaleToSend,
  state: PanelPhase,
  now: Date,
  onSend: (event: Event) => void,
): HTMLElement {
  if (state.phase === 'held') return renderHeldPanel(sale, state.message);
  const reference = sale.sale.reference;
  const observation =
    state.phase === 'checking' ||
    state.phase === 'blocked' ||
    state.phase === 'captcha' ||
    state.phase === 'not_now'
      ? state.observation
      : null;
  let outcomes: readonly CheckOutcome[] = [];
  if (state.phase === 'blocked') outcomes = state.outcomes;
  else if (observation !== null) {
    const checked = checkOffer(observation, expectedOf(sale));
    outcomes =
      state.phase === 'checking'
        ? checked.map((outcome) =>
            outcome.id === 'item' ? itemOutcome(state.item, outcome) : outcome,
          )
        : checked;
  }
  const allPass =
    outcomes.length === CHECK_ORDER.length && outcomes.every((outcome) => outcome.state === 'pass');
  const done =
    state.phase === 'sending' ||
    state.phase === 'reported' ||
    state.phase === 'queued' ||
    state.phase === 'reporting';

  const checks =
    observation === null || done
      ? null
      : h(
          'ul',
          { class: 'checks' },
          ...outcomes.map((outcome) => checkLine(outcome, sale, observation)),
        );

  const sendButton = done
    ? null
    : h(
        'button',
        {
          class: 'ext-button',
          attrs: {
            type: 'button',
            'data-testid': 'panel-send',
            ...(allPass ? {} : { disabled: '' }),
          },
          on: { click: onSend },
        },
        'Send offer',
      );

  let message: HTMLElement | null = null;
  switch (state.phase) {
    case 'waiting':
    case 'checking':
      break;
    case 'blocked':
      message = note(
        'Nothing was sent: a check above failed. Put the offer right, then send it.',
        'coral',
      );
      break;
    case 'captcha':
      message = note(
        'Steam asks for a captcha first. Answer it in Steam’s page below, then press Make Offer there.',
        'gold',
      );
      break;
    case 'sending':
      message = note('Sending the offer…', 'gold');
      break;
    case 'not_now':
      message = note(state.message, 'coral');
      break;
    case 'reporting':
      message = note('Offer sent. Reporting it to Floatline…', 'gold');
      break;
    case 'reported':
      message = note(
        `Offer sent and reported to Floatline as ${reference}.${confirmText(state.confirmation)}`,
        'mint',
      );
      break;
    case 'queued':
      message = note(
        `Offer sent. Floatline cannot be reached right now; the extension will report it as soon as it can.${confirmText(state.confirmation)}`,
        'gold',
      );
      break;
    case 'report_refused':
      message = note(
        `Offer sent, but Floatline did not take the report: ${state.message}`,
        'coral',
      );
      break;
    case 'unconfirmed_send':
      message = note(
        'Steam’s page said an offer was sent, but not after your own click on Send offer or Make Offer, so nothing was reported. If you did send it, tell Floatline on its site.',
        'coral',
      );
      break;
    case 'refused':
      message = note('Steam did not send the offer. Nothing was reported.', 'coral');
      break;
  }

  return panel(
    sale,
    state.phase,
    [
      checks ??
        (message === null ? h('p', { class: 'panel-words' }, 'Preparing the offer…') : null),
      message,
    ],
    sendButton === null
      ? []
      : [
          h('span', { class: 'panel-eyebrow' }, 'Send within'),
          h(
            'span',
            { class: 'panel-countdown', attrs: { 'data-countdown': sale.sendBy } },
            formatCountdown(new Date(sale.sendBy), now),
          ),
          h(
            'span',
            { class: 'panel-hint' },
            ...(allPass
              ? [
                  'All checks passed. Press ',
                  h('b', {}, 'Send offer'),
                  ', then confirm it in the Steam app.',
                ]
              : ['Send opens once every check passes.']),
          ),
          sendButton,
        ],
  );
}

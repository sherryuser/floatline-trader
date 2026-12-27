/** One sale, step by step: shown first when an item has just sold, and from the sale's row. */
import type { SellerSale } from '../contract.ts';
import { stageOf, wasConfirmed } from '../sale/stage.ts';
import type { Stage } from '../sale/stage.ts';
import { chip, countdown, wearBar } from '../ui/components.ts';
import { h } from '../ui/dom.ts';
import type { Child } from '../ui/dom.ts';
import {
  formatDay,
  formatFloat,
  formatMoney,
  formatRate,
  formatTime,
  WEAR_NAMES,
} from '../ui/format.ts';
import { button, fallbackButton, picture } from './parts.ts';
import type { Status } from './parts.ts';
import {
  A_PERSON_LOOKS,
  endedLine,
  irregularLine,
  isPaused,
  isStopped,
  matterOf,
  otherOfferLine,
  sellersWord,
} from './sales.ts';
import type { Drawing, Paired } from './types.ts';

/** The status on top while this sale is shown. */
export function statusOf(state: Paired, sale: SellerSale): Status {
  if (matterOf(state, sale) !== null) return { tone: 'coral', label: 'Action needed' };
  if (isPaused(state, sale)) return { tone: 'neutral', label: 'Paused' };
  switch (stageOf(sale, state.follow[sale.orderId])) {
    case 'to_send':
      return isStopped(state, sale)
        ? { tone: 'coral', label: 'Waiting' }
        : { tone: 'gold', label: 'Sending' };
    case 'confirm':
      return { tone: 'gold', label: 'Sending' };
    case 'waiting':
      return { tone: 'gold', label: 'Sent' };
    case 'ended':
      return { tone: 'neutral', label: 'Ended' };
    case 'to_cancel':
      return { tone: 'coral', label: 'Canceling' };
    case 'accepted':
      return { tone: 'violet', label: 'Protected' };
    case 'with_us':
      return { tone: 'neutral', label: 'With us' };
  }
}

function soldCard(sale: SellerSale, stage: Stage): HTMLElement {
  // Nothing is paid for a sale that came to nothing, and nothing promised while a person looks at one.
  const over = stage === 'to_cancel' || stage === 'ended';
  const facts = [
    sale.wear === null ? null : WEAR_NAMES[sale.wear],
    sale.float === null ? null : formatFloat(sale.float, 4),
  ].filter((fact) => fact !== null);
  const after =
    sale.feeBasisPoints === undefined
      ? 'You get, after the fee'
      : `You get, after the ${formatRate(sale.feeBasisPoints)} fee`;
  return h(
    'div',
    { class: 'popup-sold' },
    h(
      'div',
      { class: 'popup-sold-item' },
      picture(sale, 'popup-sold-art'),
      h(
        'span',
        { class: 'popup-sold-text' },
        h(
          'span',
          { class: 'popup-sold-reference' },
          `${over ? 'Not sold' : 'Sold'} · ${sale.reference}`,
        ),
        h('h1', { class: 'popup-sold-name' }, sale.item.name),
        facts.length === 0 ? null : h('span', { class: 'popup-sold-facts' }, facts.join(' · ')),
      ),
    ),
    sale.float === null ? null : wearBar(sale.float),
    over || stage === 'with_us'
      ? null
      : h(
          'div',
          { class: 'popup-sold-money' },
          h('span', {}, after),
          h('span', { class: 'popup-sold-payout' }, formatMoney(sale.payout)),
        ),
  );
}

type Mark = 'done' | 'now' | 'stopped' | 'next';

function step(mark: Mark, title: string, sub: string | null, extra: HTMLElement | null = null) {
  return h(
    'li',
    {
      class: 'popup-step',
      attrs: {
        'data-mark': mark,
        ...(mark === 'now' || mark === 'stopped' ? { 'aria-current': 'step' } : {}),
      },
    },
    h(
      'span',
      { class: 'popup-step-rail', attrs: { 'aria-hidden': 'true' } },
      h(
        'span',
        { class: 'popup-step-mark' },
        mark === 'done' ? '✓' : mark === 'stopped' ? '!' : null,
      ),
      h('span', { class: 'popup-step-line' }),
    ),
    h(
      'span',
      { class: 'popup-step-text' },
      h('span', { class: 'popup-step-title' }, title),
      sub === null ? null : h('span', { class: 'popup-step-sub' }, sub),
      extra,
    ),
  );
}

function within(words: string, until: string, now: Date): HTMLElement {
  return chip('gold', h('span', {}, `${words} `, countdown(until, now)));
}

function firstStep(state: Paired, sale: SellerSale, now: Date): HTMLElement {
  const matter = matterOf(state, sale);
  const until =
    sale.state.state === 'to_send' ? within('Send within', sale.state.sendBy, now) : null;
  if (matter !== null) return step('stopped', 'Not sent', matter.message, until);
  if (isStopped(state, sale)) {
    return step('stopped', 'Not sent yet', 'Waits for Steam in this browser.', until);
  }
  if (state.pausedUntil !== null && isPaused(state, sale)) {
    const end = formatTime(new Date(state.pausedUntil));
    return step('now', 'Not sent yet', `You paused sending until ${end}.`, until);
  }
  return step(
    'now',
    'Checking the buyer',
    'Goes out by itself within a minute. Then confirm it in the Steam app.',
    until,
  );
}

/** What Steam's sign-off of the offer came to; nothing where nobody can say. */
function confirmedStep(sale: SellerSale, confirmed: boolean | null): HTMLElement | null {
  if (confirmed === null) return null;
  if (!confirmed) return step('stopped', 'Not confirmed', null);
  const nothing = sale.state.state === 'sent' && sale.state.confirmation === 'none';
  return step('done', nothing ? 'Nothing to confirm' : 'Confirmed', null);
}

function confirmStep(sale: SellerSale, mark: 'now' | 'next', now: Date): HTMLElement {
  const { state } = sale;
  const confirmation = state.state === 'sent' ? state.confirmation : null;
  const until =
    mark === 'now' && state.state === 'sent' ? within('Confirm within', state.acceptBy, now) : null;
  return confirmation === 'email'
    ? step(mark, 'Confirm it from Steam’s email', 'We’ll see it right away.', until)
    : step(
        mark,
        'Confirm it in the Steam app',
        'Steam Guard › Confirmations. We’ll see it right away.',
        until,
      );
}

function lastStep(state: Paired, sale: SellerSale, stage: Stage, now: Date): HTMLElement {
  const bySteam = sale.followedOnSteam === true;
  const paid = bySteam
    ? 'Then 7 days of Steam trade protection, and you’re paid'
    : 'You’re paid once it is tradable at the buyer';
  switch (stage) {
    case 'to_cancel':
      return step(
        'stopped',
        endedLine(sale) ?? 'Not accepted in time',
        isStopped(state, sale) ? 'Cancel the offer, so nobody can take the skin.' : null,
      );
    case 'ended':
      return step('stopped', endedLine(sale) ?? 'The offer is over', null);
    case 'accepted': {
      if (irregularLine(sale, state.follow[sale.orderId]) !== null) {
        const held = sale.followed?.trade?.state === 'held_by_steam';
        const title = held ? 'Steam holds this trade' : 'Steam shows this trade undone';
        return step('stopped', title, A_PERSON_LOOKS);
      }
      const earliestAt =
        sale.state.state === 'in_protection' || sale.state.state === 'delivered'
          ? sale.state.earliestAt
          : null;
      return step(
        'done',
        'The buyer accepted',
        bySteam ? 'In Steam’s trade protection. You’re paid after it.' : paid,
        earliestAt === null ? null : chip('violet', `Pays from ${formatDay(new Date(earliestAt))}`),
      );
    }
    case 'waiting':
      return step(
        'now',
        'The buyer accepts',
        paid,
        sale.state.state === 'sent' ? within('Accept within', sale.state.acceptBy, now) : null,
      );
    case 'to_send':
    case 'confirm':
    case 'with_us':
      return step('next', 'The buyer accepts', paid);
  }
}

function timeline(state: Paired, sale: SellerSale, stage: Stage, now: Date): HTMLElement {
  const built = 'The sold skin alone. Asks for nothing back.';
  if (stage === 'with_us') {
    const why =
      irregularLine(sale, state.follow[sale.orderId]) ?? otherOfferLine(sale) ?? endedLine(sale);
    return h('ol', { class: 'popup-timeline' }, step('now', 'We are checking this sale', why));
  }
  if (stage === 'to_send') {
    return h(
      'ol',
      { class: 'popup-timeline' },
      firstStep(state, sale, now),
      step('next', 'Offer built', built),
      step('next', 'Sent to the buyer', `Tagged ${sale.reference}`),
      confirmStep(sale, 'next', now),
      lastStep(state, sale, stage, now),
    );
  }
  const offerId =
    sale.state.state === 'sent' || sale.state.state === 'cancel_offer'
      ? sale.state.tradeOfferId
      : null;
  const other = otherOfferLine(sale);
  // Of an offer the seller made without the extension, nothing was checked.
  const checked = state.sentHere.includes(sale.orderId);
  return h(
    'ol',
    { class: 'popup-timeline' },
    checked ? step('done', 'Buyer checked. No trade hold.', 'On Steam, just before sending') : null,
    checked ? step('done', 'Offer built', built) : null,
    step(
      other === null ? 'done' : 'stopped',
      'Sent to the buyer',
      other ?? `${offerId === null ? 'Tagged' : `Offer #${offerId} · tagged`} ${sale.reference}`,
    ),
    stage === 'confirm'
      ? confirmStep(sale, 'now', now)
      : confirmedStep(sale, wasConfirmed(sale, state.follow[sale.orderId])),
    lastStep(state, sale, stage, now),
  );
}

function presses(
  state: Paired,
  sale: SellerSale,
  stage: Stage,
  { actions, busy }: Drawing,
): readonly Child[] {
  const underWay = busy.has(sale.orderId);
  const matter = matterOf(state, sale);
  const to = matter?.fallback ?? null;
  const instead = to === null ? null : fallbackButton(sale.orderId, to, actions);
  switch (stage) {
    case 'to_send':
      return [
        // It goes by itself: the press is for who will not wait, and what a try that failed waits for.
        button(
          matter === null ? 'outline' : 'gold',
          underWay ? 'Sending' : 'Send now',
          () => {
            actions.sendSale(sale.orderId);
          },
          { testId: 'sale-send', disabled: underWay },
        ),
        instead,
      ];
    case 'to_cancel':
      return [
        button(
          isStopped(state, sale) ? 'gold' : 'outline',
          underWay ? 'Canceling' : 'Cancel offer',
          () => {
            actions.cancelSale(sale.orderId);
          },
          { testId: `cancel-${sale.orderId}`, disabled: underWay },
        ),
        instead,
      ];
    case 'confirm':
    case 'waiting':
      return [button('outline', 'View the offer on Steam ↗', actions.openSentOffers)];
    case 'ended':
    case 'accepted':
    case 'with_us':
      return [button('outline', 'Open Floatline ↗', actions.openSite)];
  }
}

export function saleView(state: Paired, sale: SellerSale, drawing: Drawing): HTMLElement {
  const stage = stageOf(sale, state.follow[sale.orderId]);
  return h(
    'div',
    { class: 'popup-body', attrs: { 'data-testid': 'sale-view', 'data-stage': stage } },
    h(
      'div',
      { class: 'popup-scroll popup-sale-scroll' },
      soldCard(sale, stage),
      timeline(state, sale, stage, drawing.now),
      matterOf(state, sale)?.asked === true ? sellersWord(sale.orderId, drawing) : null,
    ),
    h('div', { class: 'popup-presses' }, ...presses(state, sale, stage, drawing)),
  );
}

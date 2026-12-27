/**
 * The seller's open sales as rows: what each is, where it stands in five steps, and, where the extension
 * could not go on by itself, what it needs the seller for.
 */
import type { SaleFollowed, SellerSale } from '../contract.ts';
import type { Fallback, FollowView } from '../messages.ts';
import { MAY_BE_OUT, SALE_ENDED, TRIED_BEFORE } from '../sale/send-answer.ts';
import { stageOf } from '../sale/stage.ts';
import type { Stage } from '../sale/stage.ts';
import { chip, countdown } from '../ui/components.ts';
import { h } from '../ui/dom.ts';
import type { Child } from '../ui/dom.ts';
import { formatAgo, formatDay, formatMoney } from '../ui/format.ts';
import { button, eyebrow, fallbackButton, picture, soon, textButton } from './parts.ts';
import type { Drawing, Paired } from './types.ts';

export const ENDED: Readonly<
  Record<Extract<NonNullable<SaleFollowed['trade']>, { state: 'offer_ended' }>['how'], string>
> = {
  countered: 'The buyer answered with another offer',
  expired: 'The offer expired',
  cancelled: 'The offer was canceled',
  declined: 'The buyer declined the offer',
  items_gone: 'The item is no longer in the offer',
  cancelled_in_app: 'The offer was canceled in the Steam app',
  invalid: 'Steam says the offer is no longer valid',
};

const NOT_THE_OFFER: Readonly<Record<NonNullable<SaleFollowed['notTheOffer']>['why'], string>> = {
  gives_more_than_the_copy: 'it gives more than the sold item',
  asks_for_items: 'it asks the buyer for something',
  not_from_tradable_inventory: 'its item is not from your tradable inventory',
  another_offer_is_the_sales: 'another offer is this sale’s',
  not_taking_an_offer: 'the sale no longer takes an offer',
};

/** Said wherever a person decides about the sale's trade. */
export const A_PERSON_LOOKS = 'A person at Floatline will look before this sale is paid.';

/** What stands in the way of one sale's offer, and the seller's way on. */
export interface Matter {
  readonly message: string;
  readonly fallback: Fallback;
  /** Only the seller can say whether an earlier try made the offer. */
  readonly asked: boolean;
}

/** Why the worker does not send or cancel this sale's offer by itself; null when it does. */
export function matterOf(state: Paired, sale: SellerSale): Matter | null {
  if (sale.state.state !== 'to_send' && sale.state.state !== 'cancel_offer') return null;
  const follow = state.follow[sale.orderId];
  const asked = state.askSeller.includes(sale.orderId);
  const unsure = asked || state.maybeOut.includes(sale.orderId);
  const tried = state.tried.includes(sale.orderId) ? TRIED_BEFORE : null;
  const said = follow?.problem ?? null;
  const message = said?.message ?? (unsure ? MAY_BE_OUT : tried);
  if (message === null) return null;
  const looks = asked || (said === null && unsure);
  return { message, asked, fallback: looks ? 'sent_offers' : (follow?.fallback ?? null) };
}

/** Whether nothing goes by itself for this sale: its own matter, or Steam's in this browser. */
export function isStopped(state: Paired, sale: SellerSale): boolean {
  return state.steam !== 'found' || matterOf(state, sale) !== null;
}

/** Whether its offer waits for the end of the seller's own pause, and for nothing else. */
export function isPaused(state: Paired, sale: SellerSale): boolean {
  return state.waiting.includes(sale.orderId) && !isStopped(state, sale);
}

/** Steam's word that the trade was undone or is held, which a person at Floatline looks at. */
export function irregularLine(sale: SellerSale, follow: FollowView | undefined): string | null {
  const trade = sale.followed?.trade?.state;
  if (trade === 'held_by_steam') return `Steam holds this trade. ${A_PERSON_LOOKS}`;
  if (trade === 'undone' || follow?.tradeStatus === 12)
    return `Steam shows this trade undone. ${A_PERSON_LOOKS}`;
  return null;
}

/** An offer of the seller's that Floatline did not take for this sale's, and why. */
export function otherOfferLine(sale: SellerSale): string | null {
  const other = sale.followed?.notTheOffer ?? null;
  return other === null
    ? null
    : `Your offer ${other.tradeOfferId} is not this sale’s: ${NOT_THE_OFFER[other.why]}.`;
}

export function endedLine(sale: SellerSale): string | null {
  const trade = sale.followed?.trade ?? null;
  return trade?.state === 'offer_ended' ? ENDED[trade.how] : null;
}

type StepTone = 'gold' | 'violet' | 'coral';

/** Where each stage stands on the five: how many are done, and the color of the one it is at. */
const STEPS: Readonly<Record<Exclude<Stage, 'with_us'>, readonly [number, StepTone]>> = {
  to_send: [1, 'gold'],
  confirm: [2, 'gold'],
  waiting: [3, 'gold'],
  ended: [3, 'coral'],
  to_cancel: [3, 'coral'],
  accepted: [4, 'violet'],
};

function steps(done: number, tone: StepTone): HTMLElement {
  const bars = Array.from({ length: 5 }, (_, index) =>
    h('i', { attrs: { 'data-tone': index < done ? 'mint' : index === done ? tone : 'none' } }),
  );
  return h('span', { class: 'popup-steps', attrs: { 'aria-hidden': 'true' } }, ...bars);
}

interface Row {
  readonly sub: string;
  /** Read whole, and not cut to one line: it says what happened, or what to do. */
  readonly whole?: boolean;
  readonly side: readonly Child[];
  /** Needs the seller: the row's edge. */
  readonly edge?: 'gold';
  readonly bars?: readonly [number, StepTone] | null;
}

function time(tone: 'gold' | 'sand' | 'violet', ...words: readonly Child[]): HTMLElement {
  return h('span', { class: 'popup-time', attrs: { 'data-tone': tone } }, ...words);
}

/** `pressed`: nothing cancels it but the seller's press. */
function cancelButton(orderId: string, { actions, busy }: Drawing, pressed: boolean): HTMLElement {
  const canceling = busy.has(orderId);
  return button(
    pressed ? 'small-gold' : 'small',
    canceling ? 'Canceling' : 'Cancel offer',
    () => {
      actions.cancelSale(orderId);
    },
    { testId: `cancel-${orderId}`, disabled: canceling },
  );
}

function sentLine(sale: SellerSale, now: Date): string {
  return sale.state.state === 'sent'
    ? `Sent ${formatAgo(new Date(sale.state.reportedAt), now)}`
    : sale.reference;
}

/** One sale's row, by where it stands. */
function rowOf(state: Paired, sale: SellerSale, stage: Stage, drawing: Drawing): Row {
  const { actions, now, busy } = drawing;
  const matter = matterOf(state, sale);
  const follow = state.follow[sale.orderId];
  const left = (until: string) => [countdown(until, now, 'short'), ' left'];
  const other = otherOfferLine(sale);
  const acceptBy = sale.state.state === 'sent' ? sale.state.acceptBy : null;
  switch (stage) {
    case 'to_send': {
      const until = sale.state.state === 'to_send' ? sale.state.sendBy : sale.placedAt;
      const sending = busy.has(sale.orderId);
      if (matter === null) {
        return {
          sub: other ?? `Sold ${formatMoney(sale.price)} · ${sale.reference}`,
          whole: other !== null,
          side: [
            isStopped(state, sale)
              ? chip('coral', 'Waiting')
              : isPaused(state, sale)
                ? chip('neutral', 'Paused')
                : chip('gold', 'Sending'),
            time('gold', ...left(until)),
          ],
        };
      }
      const send = button(
        'small-gold',
        sending ? 'Sending' : 'Send',
        () => {
          actions.sendSale(sale.orderId);
        },
        { testId: `send-${sale.orderId}`, disabled: sending },
      );
      return {
        sub: matter.message,
        whole: true,
        edge: 'gold',
        side: [
          time('gold', ...left(until)),
          send,
          matter.fallback === null ? null : fallbackButton(sale.orderId, matter.fallback, actions),
        ],
      };
    }
    case 'confirm': {
      const byEmail = sale.state.state === 'sent' && sale.state.confirmation === 'email';
      return {
        sub: other ?? sentLine(sale, now),
        whole: other !== null,
        edge: 'gold',
        side: [
          chip('gold', byEmail ? 'Confirm by email' : 'Confirm in app'),
          acceptBy === null ? null : time('gold', ...left(acceptBy)),
        ],
      };
    }
    case 'waiting':
      return {
        sub: other ?? sentLine(sale, now),
        whole: other !== null,
        side: [
          chip('neutral', 'With the buyer'),
          acceptBy === null ? null : time('sand', ...left(acceptBy)),
        ],
      };
    case 'ended':
      return {
        sub: `${endedLine(sale) ?? 'The offer is over'}.`,
        whole: true,
        side: [chip('neutral', 'Ended')],
      };
    case 'to_cancel': {
      const stopped = isStopped(state, sale);
      const why = endedLine(sale) ?? 'Not accepted in time';
      const to = matter?.fallback ?? null;
      return {
        sub: matter?.message ?? (stopped ? `${why}. Cancel the offer.` : `${why}.`),
        whole: true,
        ...(stopped ? { edge: 'gold' } : {}),
        side: [
          cancelButton(sale.orderId, drawing, stopped),
          to === null ? null : fallbackButton(sale.orderId, to, actions),
        ],
      };
    }
    case 'accepted': {
      const irregular = irregularLine(sale, follow);
      const earliestAt =
        sale.state.state === 'in_protection' || sale.state.state === 'delivered'
          ? sale.state.earliestAt
          : null;
      return {
        sub: irregular ?? `You get ${formatMoney(sale.payout)}`,
        whole: irregular !== null,
        ...(irregular === null ? {} : { bars: [4, 'coral'] }),
        side: [
          irregular === null ? chip('violet', 'Protected') : chip('coral', 'With us'),
          earliestAt === null || irregular !== null
            ? null
            : time('violet', `Pays from ${formatDay(new Date(earliestAt))}`),
        ],
      };
    }
    case 'with_us': {
      const line = irregularLine(sale, follow) ?? other ?? endedLine(sale);
      return {
        sub: line ?? 'We are checking this sale',
        whole: line !== null,
        bars: null,
        side: [chip('neutral', 'With us')],
      };
    }
  }
}

/** Of a try whose end is not known: the seller's word opens the way again, and what being wrong costs is said beside it. */
export function sellersWord(orderId: string, { actions }: Drawing): HTMLElement {
  return h(
    'div',
    { class: 'popup-ask', attrs: { 'data-testid': `ask-seller-${orderId}` } },
    h('span', {}, 'If you are wrong, the buyer gets a second offer.'),
    button(
      'small',
      'It is not there. Send again.',
      () => {
        actions.noneThere(orderId);
      },
      { testId: `none-there-${orderId}` },
    ),
  );
}

function saleRow(state: Paired, sale: SellerSale, drawing: Drawing): HTMLElement {
  const stage = stageOf(sale, state.follow[sale.orderId]);
  const row = rowOf(state, sale, stage, drawing);
  const bars = row.bars === undefined && stage !== 'with_us' ? STEPS[stage] : (row.bars ?? null);
  return h(
    'li',
    {
      class: 'popup-sale',
      attrs: {
        'data-order': sale.orderId,
        'data-state': sale.state.state,
        ...(row.edge === undefined ? {} : { 'data-edge': row.edge }),
      },
    },
    h(
      'div',
      { class: 'popup-sale-main' },
      h(
        'button',
        {
          class: 'popup-sale-open',
          attrs: { type: 'button', 'data-testid': `open-${sale.orderId}` },
          on: {
            click: () => {
              drawing.actions.showView({ sale: sale.orderId });
            },
          },
        },
        picture(sale, 'popup-thumb'),
        h(
          'span',
          { class: 'popup-sale-text' },
          h('span', { class: 'popup-sale-name' }, sale.item.name),
          h(
            'span',
            { class: 'popup-sale-sub', attrs: { 'data-whole': String(row.whole ?? false) } },
            row.sub,
          ),
        ),
      ),
      h('span', { class: 'popup-sale-side' }, ...row.side),
    ),
    bars === null ? null : steps(bars[0], bars[1]),
    matterOf(state, sale)?.asked === true ? sellersWord(sale.orderId, drawing) : null,
  );
}

function plainRow(
  { orderId, kind, name, edge }: { orderId: string; kind: string; name: string; edge?: string },
  lines: readonly (HTMLElement | null)[],
  side: HTMLElement | null,
): HTMLElement {
  return h(
    'li',
    {
      class: 'popup-sale',
      attrs: {
        'data-order': orderId,
        'data-state': kind,
        ...(edge === undefined ? {} : { 'data-edge': edge }),
      },
    },
    h(
      'div',
      { class: 'popup-sale-main' },
      h(
        'span',
        { class: 'popup-sale-text' },
        h('span', { class: 'popup-sale-name' }, name),
        ...lines,
      ),
      side === null ? null : h('span', { class: 'popup-sale-side' }, side),
    ),
  );
}

function wholeLine(text: string, attrs: Readonly<Record<string, string>> = {}): HTMLElement {
  return h('span', { class: 'popup-sale-sub', attrs: { 'data-whole': 'true', ...attrs } }, text);
}

export type Leftover = readonly [orderId: string, follow: FollowView];

/** The sales that ended with an offer of the seller's still open at Steam. */
export function leftoversOf(state: Paired): readonly Leftover[] {
  return Object.entries(state.follow).filter(([, follow]) => follow.leftover.length > 0);
}

/** Whether one of them waits for the seller's own press. */
export function needsPress(state: Paired, sales: readonly SellerSale[]): boolean {
  return leftoversOf(state).length > 0 || sales.some((sale) => matterOf(state, sale) !== null);
}

function leftoverRow([orderId, follow]: Leftover, drawing: Drawing): HTMLElement {
  const { leftover, leftoverAsking: asking } = follow;
  const [one, asks] = [leftover.length === 1, asking.length === 1];
  return plainRow(
    { orderId, kind: 'leftover', name: follow.reference, edge: 'coral' },
    [
      wholeLine(
        follow.problem?.message ??
          `This sale has ended, but your ${one ? 'offer' : 'offers'} ${leftover.join(', ')} for it ${one ? 'is' : 'are'} still open at Steam. Cancel ${one ? 'it' : 'them'} so the buyer cannot accept.`,
      ),
      asking.length === 0
        ? null
        : wholeLine(
            `${asks ? 'Offer' : 'Offers'} ${asking.join(', ')} ${asks ? 'asks' : 'ask'} for items in return: your own trade, so it is canceled only if you press Cancel.`,
            { 'data-testid': `asks-back-${orderId}` },
          ),
    ],
    cancelButton(orderId, drawing, true),
  );
}

/** Canceled by the worker itself. A sale still listed says it on its own row. */
function canceledRows(state: Paired, sales: readonly SellerSale[]): readonly HTMLElement[] {
  return Object.entries(state.follow).flatMap(([orderId, { canceledItem, reference }]) =>
    canceledItem === null || sales.some((sale) => sale.orderId === orderId)
      ? []
      : [
          plainRow(
            { orderId, kind: 'canceled', name: canceledItem },
            [wholeLine(`${reference} · ${SALE_ENDED}`)],
            null,
          ),
        ],
  );
}

/** What needs the seller first; within one stage, the newest first, as Floatline gives them. */
const ORDER: readonly Stage[] = [
  'to_send',
  'confirm',
  'to_cancel',
  'waiting',
  'ended',
  'with_us',
  'accepted',
];

function inOrder(state: Paired, sales: readonly SellerSale[]): readonly SellerSale[] {
  const rank = (sale: SellerSale) => {
    const stage = stageOf(sale, state.follow[sale.orderId]);
    const pressed =
      matterOf(state, sale) !== null || (stage === 'to_cancel' && isStopped(state, sale));
    return pressed ? -1 : ORDER.indexOf(stage);
  };
  return [...sales].sort((a, b) => rank(a) - rank(b));
}

/** "Trades in progress": the open sales, what is left of ended ones, and what is not built yet. */
export function salesList(
  state: Paired,
  sales: readonly SellerSale[],
  drawing: Drawing,
): readonly HTMLElement[] {
  return [
    h(
      'div',
      { class: 'popup-list-head' },
      eyebrow(`Trades in progress · ${String(sales.length)}`),
      textButton('History', drawing.actions.openHistory),
    ),
    h(
      'ul',
      { class: 'popup-list' },
      ...leftoversOf(state).map((leftover) => leftoverRow(leftover, drawing)),
      ...inOrder(state, sales).map((sale) => saleRow(state, sale, drawing)),
      ...canceledRows(state, sales),
      sales.length === 0
        ? h(
            'li',
            { class: 'popup-empty' },
            'No open sales. When an item of yours sells, it shows here.',
          )
        : null,
      h(
        'li',
        { class: 'popup-sale popup-sale-soon' },
        h(
          'div',
          { class: 'popup-sale-main' },
          h(
            'span',
            { class: 'popup-sale-text' },
            h('span', { class: 'popup-sale-name' }, 'What you buy'),
            h('span', { class: 'popup-sale-sub' }, 'Every offer checked against your order'),
          ),
          h('span', { class: 'popup-sale-side' }, soon()),
        ),
      ),
    ),
  ];
}

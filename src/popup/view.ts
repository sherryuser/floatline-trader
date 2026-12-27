/**
 * The toolbar popup, drawn from what the background worker answers: the overview of the seller's
 * open sales with what following them on Steam found, the sale alert when an item has just sold,
 * the settings, and pairing when the extension is not paired. Drawing only: every action is a
 * callback.
 */
import { agreementNote } from '../agreement.ts';
import type { Rarity, SaleFollowed, SellerSale, SellerStep, SteamSight } from '../contract.ts';
import type { Fallback, FollowView, PopupState, Settings, SteamAccountState } from '../messages.ts';
import {
  chip,
  dot,
  icon,
  medallion,
  replacePrompt,
  switchControl,
  wearBar,
} from '../ui/components.ts';
import { MAY_BE_OUT, SALE_ENDED, TRIED_BEFORE } from '../sale/send-answer.ts';
import { SITE_PATHS, siteUrl } from '../site-paths.ts';
import { h } from '../ui/dom.ts';
import {
  formatAgo,
  formatCountdown,
  formatDateTime,
  formatDeduction,
  formatFloat,
  formatMoney,
  formatRate,
  WEAR_NAMES,
} from '../ui/format.ts';

export type View = 'overview' | 'alert' | 'settings';

/** A typed code waiting for the seller's word before it replaces the current connection. */
export interface ReplaceQuestion {
  readonly connectedTo: string | null;
}

/** What the popup says after the seller's own action, and where they can go instead. */
export interface Notice {
  readonly tone: 'problem' | 'done';
  readonly message: string;
  /** Steam's own page for this sale, when the extension could not do it itself. */
  readonly fallback: { readonly orderId: string; readonly to: Exclude<Fallback, null> } | null;
}

/** What the popup draws beyond the worker's state: its own notes and what is under way. */
export interface PopupExtras {
  readonly pairProblem?: string | null;
  readonly notice?: Notice | null;
  readonly prompt?: ReplaceQuestion | null;
  /** Sales whose Send or Cancel is under way. */
  readonly busy?: ReadonlySet<string>;
  /** What a development build adds, in the settings and under the pairing form. */
  readonly development?: HTMLElement | null;
}

export interface PopupActions {
  /** Send: what a sale tried before waits for. The worker sends the others by itself. */
  readonly sendSale: (orderId: string) => void;
  /** Steam's own trade offer page for the sale, prepared, when the worker could not send. */
  readonly openSale: (orderId: string) => void;
  /** The seller looked and saw no offer for the sale among their sent ones: on to Steam's page. */
  readonly noneThere: (orderId: string) => void;
  /** Cancel: the worker cancels the offer the sale says to cancel. */
  readonly cancelSale: (orderId: string) => void;
  readonly openSite: () => void;
  readonly openSentOffers: () => void;
  readonly showView: (view: View) => void;
  readonly pair: (code: string) => void;
  /** The seller agreed to replace the current connection with the code they typed. */
  readonly replace: () => void;
  readonly keep: () => void;
  readonly disconnect: () => void;
  readonly saveSettings: (settings: Settings) => void;
  /** Steam's own page, where an ended session is renewed. */
  readonly openSteam: () => void;
}

/** Steam's sent offers page; Steam sends `/my/` to the signed-in seller's own profile. */
export const STEAM_SENT_OFFERS_URL = 'https://steamcommunity.com/my/tradeoffers/sent/';

export const VERSION = '1.0.0';

const RARITY_VARIABLES: Readonly<Record<Rarity, string>> = {
  consumer: 'var(--fl-rarity-consumer)',
  industrial: 'var(--fl-rarity-industrial)',
  milspec: 'var(--fl-rarity-milspec)',
  restricted: 'var(--fl-rarity-restricted)',
  classified: 'var(--fl-rarity-classified)',
  covert: 'var(--fl-rarity-covert)',
  extraordinary: 'var(--fl-rarity-extraordinary)',
};

function rarityColor(rarity: Rarity | null): string {
  return rarity === null ? 'var(--fl-sand-dim)' : RARITY_VARIABLES[rarity];
}

function header(state: PopupState, actions: PopupActions, view: View): HTMLElement {
  const status = !state.paired
    ? chip('muted', 'Not paired')
    : state.problem !== null
      ? chip('coral', dot(), 'Not connected')
      : chip('mint', dot(), 'Connected');
  const name = state.paired ? (state.popup?.seller.displayName ?? null) : null;
  const avatarUrl = state.paired ? (state.popup?.seller.avatarUrl ?? null) : null;
  const avatar = state.paired
    ? h(
        'button',
        {
          class: 'popup-avatar',
          attrs: {
            type: 'button',
            'aria-label': view === 'settings' ? 'Back to your sales' : 'Settings',
            'data-testid': 'settings-toggle',
          },
          on: {
            click: () => {
              actions.showView(view === 'settings' ? 'overview' : 'settings');
            },
          },
        },
        avatarUrl === null
          ? (name?.slice(0, 1).toUpperCase() ?? '')
          : h('img', { attrs: { src: avatarUrl, alt: '' } }),
      )
    : null;
  return h(
    'header',
    { class: 'popup-header' },
    medallion(28, 8),
    h(
      'span',
      { class: 'popup-brand' },
      h('span', { class: 'ext-wordmark' }, 'FLOATLINE'),
      h('span', { class: 'popup-brand-sub' }, 'Trader extension'),
    ),
    h('span', { class: 'popup-status' }, status),
    avatar,
  );
}

const STEP_LABELS: Readonly<Record<Exclude<SellerStep, 'extension'>, string>> = {
  tradeLink: 'Trade link',
  steamGuard: 'Steam Guard',
};

function readinessChips(state: Extract<PopupState, { paired: true }>): HTMLElement {
  const popup = state.popup;
  const missing =
    popup === null || popup.seller.readiness.state === 'ready' ? [] : popup.seller.readiness.steps;
  const chips: HTMLElement[] = [];
  const name = popup?.seller.displayName ?? null;
  chips.push(steamChip(state.steam, name));
  for (const step of ['tradeLink', 'steamGuard'] as const) {
    const ok = !missing.includes(step);
    chips.push(
      chip(
        'neutral',
        icon(ok ? 'check' : 'danger'),
        ok ? STEP_LABELS[step] : `${STEP_LABELS[step]} needed`,
      ),
    );
  }
  return h('div', { class: 'popup-chips' }, ...chips);
}

/** The Steam account in this browser: a check only once it was compared with the seller's and is theirs. */
function steamChip(account: SteamAccountState, name: string | null): HTMLElement {
  switch (account) {
    case 'found':
      return chip('neutral', icon('check'), name === null ? 'Steam' : `Steam: ${name}`);
    case 'not_checked':
      return chip('neutral', 'Steam not checked');
    case 'signed_out':
      return chip('coral', icon('danger'), 'Steam signed out');
    case 'other_account':
      return chip('coral', icon('danger'), 'Another Steam account');
    case 'ended':
      return chip('coral', icon('danger'), 'Open Steam');
    case 'unreadable':
      return chip('coral', icon('danger'), 'Cannot read Steam');
    case 'unavailable':
      return chip('neutral', icon('danger'), 'Steam not answering');
  }
}

/** Said above the sales when the extension cannot follow them on Steam in this browser. */
function steamNote(
  here: SteamAccountState,
  sight: SteamSight | null,
  name: string | null,
  actions: PopupActions,
): HTMLElement | null {
  // Floatline hears of an ended session before a follow does, which needs a sale to follow.
  const account = here === 'found' && sight?.state === 'ended' ? 'ended' : here;
  const text =
    account === 'found' && sight?.state === 'refused'
      ? 'Steam does not accept your sign-in right now. We try again by ourselves.'
      : account === 'signed_out'
        ? `Steam is signed out in this browser. Sign in${name === null ? '' : ` as ${name}`} so the extension can send and follow your offers.`
        : account === 'other_account'
          ? `Steam is signed in to another account in this browser. Sign in${name === null ? ' with the account you sell from' : ` as ${name}`} so the extension can send and follow your offers.`
          : account === 'ended'
            ? 'Your Steam session ended.'
            : account === 'unreadable'
              ? 'Cannot read your Steam session.'
              : null;
  // The two that Steam's own page mends.
  const opens = account === 'ended' || account === 'signed_out';
  return text === null
    ? null
    : h(
        'div',
        { class: 'popup-problem', attrs: { role: 'status', 'data-testid': 'steam-account' } },
        icon('danger', 14),
        h('span', {}, text),
        opens
          ? h(
              'button',
              {
                class: 'ext-button popup-small-button',
                attrs: { type: 'button', 'data-kind': 'ghost', 'data-testid': 'open-steam' },
                on: { click: actions.openSteam },
              },
              'Open Steam',
            )
          : null,
      );
}

function thumb(sale: SellerSale): HTMLElement {
  const color = rarityColor(sale.item.rarity);
  return h(
    'span',
    { class: 'popup-thumb', style: { '--ext-rarity': color } },
    h('img', { attrs: { src: sale.item.imageUrl, alt: '' } }),
    h('span', { class: 'ext-rarity-corner' }),
  );
}

function row(sale: SellerSale, sub: string, side: HTMLElement, highlighted = false): HTMLElement {
  return h(
    'div',
    {
      class: 'popup-row',
      attrs: {
        'data-order': sale.orderId,
        'data-state': sale.state.state,
        ...(highlighted ? { 'data-highlight': 'true' } : {}),
      },
    },
    thumb(sale),
    h(
      'span',
      { class: 'popup-row-text' },
      h('span', { class: 'popup-row-name' }, sale.item.name),
      h('span', { class: 'popup-row-sub' }, sub),
    ),
    side,
  );
}

function groupHeader(label: string, count: number, right: HTMLElement | null): HTMLElement {
  return h(
    'div',
    { class: 'popup-group' },
    h('span', { class: 'ext-eyebrow' }, label),
    h('span', { class: 'popup-group-count' }, String(count)),
    right === null ? null : h('span', { class: 'popup-group-right' }, right),
  );
}

function countdown(until: string, now: Date): HTMLElement {
  return h(
    'span',
    { class: 'popup-countdown', attrs: { 'data-countdown': until } },
    formatCountdown(new Date(until), now),
  );
}

const ENDED: Readonly<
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

/**
 * What Floatline kept of the extension's last look at the sale's trade (`followed`), in a line;
 * null when nothing was seen, and the row then says what the sale's own state says.
 */
export function followedLine(sale: SellerSale): string | null {
  const followed = sale.followed ?? null;
  if (followed === null) return null;
  if (followed.notTheOffer !== null) {
    return `Your offer ${followed.notTheOffer.tradeOfferId} is not this sale’s: ${NOT_THE_OFFER[followed.notTheOffer.why]}.`;
  }
  const trade = followed.trade;
  if (trade === null) return null;
  switch (trade.state) {
    case 'confirm_in_app':
      return 'Offer sent · confirm it in the Steam Mobile app';
    case 'waiting_for_buyer':
      return 'Offer sent · waiting on the buyer';
    case 'accepted':
      return 'Buyer accepted · in trade protection';
    case 'offer_ended':
      return `${ENDED[trade.how]}.`;
    case 'held_by_steam':
      return 'Steam holds this trade. A person at Floatline will look before this sale is paid.';
    case 'undone':
      return 'Steam shows this trade undone. A person at Floatline will look before this sale is paid.';
  }
}

function sentSub(sale: SellerSale, follow: FollowView | undefined, now: Date): string {
  if (sale.state.state !== 'sent') return '';
  const ago = `Offer sent ${formatAgo(new Date(sale.state.reportedAt), now)}`;
  // What Steam shows now goes before what was reported when the offer was sent.
  if (follow?.step === 'confirm') return `${ago} · confirm it in the Steam Mobile app`;
  if (follow?.step === 'wait_for_buyer') return `${ago} · waiting on the buyer`;
  switch (sale.state.confirmation) {
    case 'mobile':
      return `${ago} · confirm it in the Steam Mobile app`;
    case 'email':
      return `${ago} · confirm it from Steam’s email`;
    case 'none':
    case null:
      return ago;
  }
}

function fallbackButton(
  orderId: string,
  to: Exclude<Fallback, null>,
  actions: PopupActions,
): HTMLElement {
  return h(
    'button',
    {
      class: 'ext-button popup-small-button',
      attrs: { type: 'button', 'data-kind': 'ghost', 'data-testid': `fallback-${orderId}` },
      on: {
        click: () => {
          if (to === 'trade_offer_page') actions.openSale(orderId);
          else actions.openSentOffers();
        },
      },
    },
    to === 'trade_offer_page' ? 'Open in Steam' : 'Open offers',
  );
}

/**
 * Where the extension cannot read Steam and a try has no known end, only the seller can look. Their word
 * opens the way again; that it may make a second offer is said here and nowhere else.
 */
function sellersWord(orderId: string, actions: PopupActions): HTMLElement {
  return h(
    'div',
    { class: 'popup-problem', attrs: { 'data-testid': `ask-seller-${orderId}` } },
    h('span', {}, 'If you are wrong, the buyer gets a second offer.'),
    h(
      'button',
      {
        class: 'ext-button popup-small-button',
        attrs: { type: 'button', 'data-kind': 'ghost', 'data-testid': `none-there-${orderId}` },
        on: {
          click: () => {
            actions.noneThere(orderId);
          },
        },
      },
      'It is not there. Send again.',
    ),
  );
}

function protectionSide(placedAt: string, earliestAt: string, now: Date): HTMLElement {
  const start = new Date(placedAt).getTime();
  const end = new Date(earliestAt).getTime();
  const share =
    end <= start ? 1 : Math.min(1, Math.max(0, (now.getTime() - start) / (end - start)));
  return h(
    'span',
    { class: 'popup-protection' },
    h(
      'span',
      { class: 'popup-protection-date' },
      `not before ${formatDateTime(new Date(earliestAt))}`,
    ),
    h(
      'span',
      { class: 'popup-protection-bar', attrs: { 'aria-hidden': 'true' } },
      h('span', { style: { width: `${Math.round(share * 100)}%` } }),
    ),
  );
}

/** The worker sends and cancels by itself: whether something stands in its way for this sale. */
function isStopped(state: Extract<PopupState, { paired: true }>, orderId: string): boolean {
  return (
    state.steam !== 'found' ||
    (state.follow[orderId]?.problem ?? null) !== null ||
    state.tried.includes(orderId)
  );
}

function overview(
  state: Extract<PopupState, { paired: true }>,
  actions: PopupActions,
  now: Date,
  busy: ReadonlySet<string>,
): HTMLElement {
  const popup = state.popup;
  const body = h('div', { class: 'popup-body' });
  if (popup === null) {
    body.append(
      h(
        'div',
        { class: 'popup-problem', attrs: { role: 'alert' } },
        icon('danger', 14),
        h('span', {}, state.problem?.message ?? 'Floatline did not answer.'),
      ),
    );
    return body;
  }
  const inProgress = popup.sales.length;
  body.append(
    h(
      'div',
      { class: 'popup-balance' },
      h(
        'div',
        {},
        h('div', { class: 'ext-eyebrow' }, 'Balance'),
        h(
          'div',
          { class: 'popup-balance-amount ext-gold-text', attrs: { 'data-testid': 'balance' } },
          formatMoney(popup.available),
        ),
      ),
      h(
        'div',
        {},
        h('div', { class: 'ext-eyebrow' }, 'Pending'),
        h('div', { class: 'popup-pending-amount' }, formatMoney(popup.pending)),
        h(
          'div',
          { class: 'popup-pending-note' },
          `${inProgress} ${inProgress === 1 ? 'sale' : 'sales'} in progress`,
        ),
      ),
      readinessChips(state),
    ),
  );
  const note = steamNote(state.steam, popup.steam, popup.seller.displayName, actions);
  if (note !== null) body.append(note);

  const list = h('div', { class: 'popup-list' });
  const by = (wanted: readonly SellerSale['state']['state'][]) =>
    popup.sales.filter((sale) => wanted.includes(sale.state.state));

  const actionNeeded = () => h('span', { class: 'popup-action-needed' }, 'Action needed');

  const toSend = by(['to_send']);
  if (toSend.length > 0) {
    const stopped = toSend.some((sale) => isStopped(state, sale.orderId));
    list.append(
      groupHeader(stopped ? 'Send now' : 'To send', toSend.length, stopped ? actionNeeded() : null),
    );
    const box = h('div', { class: 'popup-send-box' });
    for (const sale of toSend) {
      if (sale.state.state !== 'to_send') continue;
      const follow = state.follow[sale.orderId];
      const sending = busy.has(sale.orderId);
      const button = h(
        'button',
        {
          class: 'popup-send-button',
          attrs: { type: 'button', 'data-testid': `send-${sale.orderId}` },
          on: {
            click: () => {
              actions.sendSale(sale.orderId);
            },
          },
        },
        sending ? 'Sending' : 'Send',
      );
      button.disabled = sending;
      const asked = state.askSeller.includes(sale.orderId);
      const fallback = asked ? 'sent_offers' : (follow?.fallback ?? null);
      box.append(
        row(
          sale,
          follow?.problem?.message ??
            (asked
              ? MAY_BE_OUT
              : state.tried.includes(sale.orderId)
                ? TRIED_BEFORE
                : `Sold ${formatMoney(sale.price)} · ${sale.reference}`),
          h(
            'span',
            { class: 'popup-send-side' },
            countdown(sale.state.sendBy, now),
            button,
            fallback === null ? null : fallbackButton(sale.orderId, fallback, actions),
          ),
          true,
        ),
      );
      if (asked) box.append(sellersWord(sale.orderId, actions));
    }
    list.append(box);
  }

  const toCancel = by(['cancel_offer']);
  if (toCancel.length > 0) {
    const stopped = toCancel.some((sale) => isStopped(state, sale.orderId));
    list.append(
      groupHeader(
        stopped ? 'Cancel your offer' : 'To cancel',
        toCancel.length,
        stopped ? actionNeeded() : null,
      ),
    );
    for (const sale of toCancel) {
      const follow = state.follow[sale.orderId];
      const cancelling = busy.has(sale.orderId);
      const cancel = h(
        'button',
        {
          class: 'ext-button popup-small-button',
          attrs: { type: 'button', 'data-testid': `cancel-${sale.orderId}` },
          on: {
            click: () => {
              actions.cancelSale(sale.orderId);
            },
          },
        },
        cancelling ? 'Canceling' : 'Cancel offer',
      );
      cancel.disabled = cancelling;
      list.append(
        row(
          sale,
          follow?.problem?.message ??
            followedLine(sale) ??
            (isStopped(state, sale.orderId)
              ? 'Not accepted in time. Cancel the offer.'
              : 'Not accepted in time.'),
          h(
            'span',
            { class: 'popup-send-side' },
            cancel,
            follow?.fallback === null || follow?.fallback === undefined
              ? null
              : fallbackButton(sale.orderId, follow.fallback, actions),
          ),
        ),
      );
    }
  }

  const sent = by(['sent']);
  if (sent.length > 0) {
    list.append(groupHeader('Waiting on buyer', sent.length, null));
    for (const sale of sent) {
      list.append(
        row(
          sale,
          followedLine(sale) ?? sentSub(sale, state.follow[sale.orderId], now),
          chip('neutral', 'Sent'),
        ),
      );
    }
  }

  const protection = by(['in_protection', 'delivered']);
  if (protection.length > 0) {
    const bySteam = protection.filter((sale) => sale.followedOnSteam === true).length;
    // Of both kinds at once, and neither is said of them all.
    const whenPaid =
      bySteam === protection.length
        ? 'paid after Steam’s protection'
        : bySteam === 0
          ? 'paid once tradable at the buyer'
          : null;
    list.append(
      groupHeader(
        'Trade protection',
        protection.length,
        whenPaid === null ? null : h('span', { class: 'popup-group-note' }, whenPaid),
      ),
    );
    for (const sale of protection) {
      if (sale.state.state !== 'in_protection' && sale.state.state !== 'delivered') continue;
      const undone = state.follow[sale.orderId]?.tradeStatus === 12;
      const where =
        sale.state.state === 'delivered' && sale.followedOnSteam !== true
          ? 'Seen at the buyer'
          : 'Buyer accepted';
      list.append(
        row(
          sale,
          followedLine(sale) ??
            (undone
              ? 'Steam shows this trade undone. A person at Floatline will look before this sale is paid.'
              : `${where} · you get ${formatMoney(sale.payout)}`),
          protectionSide(sale.placedAt, sale.state.earliestAt, now),
        ),
      );
    }
  }

  const withUs = by(['with_us']);
  if (withUs.length > 0) {
    list.append(groupHeader('With Floatline', withUs.length, null));
    for (const sale of withUs) {
      list.append(
        row(sale, followedLine(sale) ?? 'We are checking this sale', chip('muted', 'With us')),
      );
    }
  }

  const leftovers = Object.entries(state.follow).filter(([, follow]) => follow.leftover.length > 0);
  if (leftovers.length > 0) {
    list.append(
      groupHeader(
        'Left open at Steam',
        leftovers.length,
        h('span', { class: 'popup-action-needed' }, 'Action needed'),
      ),
    );
    for (const [orderId, follow] of leftovers) {
      const cancelling = busy.has(orderId);
      const cancel = h(
        'button',
        {
          class: 'ext-button popup-small-button',
          attrs: { type: 'button', 'data-testid': `cancel-${orderId}` },
          on: {
            click: () => {
              actions.cancelSale(orderId);
            },
          },
        },
        cancelling ? 'Canceling' : 'Cancel offer',
      );
      cancel.disabled = cancelling;
      list.append(
        h(
          'div',
          { class: 'popup-row', attrs: { 'data-order': orderId, 'data-state': 'leftover' } },
          h(
            'span',
            { class: 'popup-row-text' },
            h('span', { class: 'popup-row-name' }, follow.reference),
            h(
              'span',
              { class: 'popup-row-sub' },
              follow.problem?.message ??
                `This sale has ended, but your ${follow.leftover.length === 1 ? 'offer' : 'offers'} ${follow.leftover.join(', ')} for it ${follow.leftover.length === 1 ? 'is' : 'are'} still open at Steam. Cancel ${follow.leftover.length === 1 ? 'it' : 'them'} so the buyer cannot accept.`,
            ),
            follow.leftoverAsking.length === 0
              ? null
              : h(
                  'span',
                  { class: 'popup-row-sub', attrs: { 'data-testid': `asks-back-${orderId}` } },
                  `${follow.leftoverAsking.length === 1 ? 'Offer' : 'Offers'} ${follow.leftoverAsking.join(', ')} ${follow.leftoverAsking.length === 1 ? 'asks' : 'ask'} for items in return: your own trade, so it is canceled only if you press Cancel.`,
                ),
          ),
          h('span', { class: 'popup-send-side' }, cancel),
        ),
      );
    }
  }

  // Canceled by the worker itself. A sale still listed above says it on its own row.
  const canceled = Object.entries(state.follow).flatMap(([orderId, { canceledItem, reference }]) =>
    canceledItem === null || popup.sales.some((sale) => sale.orderId === orderId)
      ? []
      : [{ orderId, canceledItem, reference }],
  );
  if (canceled.length > 0) {
    list.append(groupHeader('Canceled at Steam', canceled.length, null));
    for (const { orderId, canceledItem, reference } of canceled) {
      list.append(
        h(
          'div',
          { class: 'popup-row', attrs: { 'data-order': orderId, 'data-state': 'canceled' } },
          h(
            'span',
            { class: 'popup-row-text' },
            h('span', { class: 'popup-row-name' }, canceledItem),
            h('span', { class: 'popup-row-sub' }, `${reference} · ${SALE_ENDED}`),
          ),
        ),
      );
    }
  }

  if (popup.sales.length === 0) {
    list.append(
      h(
        'p',
        { class: 'popup-empty' },
        'No open sales. When an item of yours sells, it shows here.',
      ),
    );
  }
  body.append(list);
  return body;
}

function footer(actions: PopupActions): HTMLElement {
  return h(
    'footer',
    { class: 'popup-footer' },
    h(
      'span',
      { class: 'popup-footer-word' },
      'Offers go out by themselves. ',
      h('br'),
      'You confirm in the Steam app.',
    ),
    h(
      'button',
      {
        class: 'ext-button',
        attrs: { type: 'button', 'data-kind': 'ghost' },
        on: { click: actions.openSite },
      },
      'Open Floatline',
    ),
  );
}

function alertView(
  sale: SellerSale,
  actions: PopupActions,
  now: Date,
  /** `stopped`: something keeps the worker from sending it, and waiting for that is no way. */
  { busy, stopped }: { readonly busy: ReadonlySet<string>; readonly stopped: boolean },
): HTMLElement {
  if (sale.state.state !== 'to_send') return h('div');
  const color = rarityColor(sale.item.rarity);
  const [weapon, ...skin] = sale.item.name.split(' | ');
  const title = skin.length > 0 ? skin.join(' | ') : sale.item.name;
  const subParts = [
    skin.length > 0 ? weapon : null,
    sale.wear === null ? null : WEAR_NAMES[sale.wear],
  ].filter((part): part is string => part !== null && part !== undefined);
  const sendBy = new Date(sale.state.sendBy);
  const total = sendBy.getTime() - new Date(sale.placedAt).getTime();
  const left = Math.max(0, sendBy.getTime() - now.getTime());
  const share = total <= 0 ? 0 : Math.min(1, left / total);
  return h(
    'div',
    { class: 'popup-body popup-alert', attrs: { 'data-testid': 'sale-alert' } },
    h(
      'div',
      { class: 'popup-alert-top' },
      chip('gold', dot(), 'Item sold'),
      h('span', { class: 'popup-alert-ago' }, formatAgo(new Date(sale.placedAt), now)),
    ),
    h(
      'div',
      { class: 'popup-alert-card' },
      h(
        'div',
        { class: 'popup-alert-names' },
        h('div', { class: 'popup-alert-title' }, title),
        h('div', { class: 'popup-alert-sub' }, subParts.join(' · ')),
      ),
      h(
        'div',
        { class: 'popup-alert-art', style: { '--ext-rarity': color } },
        h('img', { attrs: { src: sale.item.imageUrl, alt: '' } }),
        h('span', { class: 'ext-rarity-corner' }),
      ),
      sale.float === null
        ? null
        : h(
            'div',
            { class: 'popup-alert-float' },
            wearBar(sale.float),
            h(
              'div',
              { class: 'popup-alert-float-line' },
              h('span', {}, formatFloat(sale.float, 6)),
              sale.paintSeed === null
                ? null
                : h('span', { class: 'popup-alert-pattern' }, `Pattern #${sale.paintSeed}`),
            ),
          ),
    ),
    h(
      'div',
      { class: 'popup-alert-money' },
      h('span', {}, 'Sold for'),
      h('span', { class: 'popup-alert-figure' }, formatMoney(sale.price)),
      h(
        'span',
        {},
        sale.feeBasisPoints === undefined ? 'Fee' : `Fee ${formatRate(sale.feeBasisPoints)}`,
      ),
      h('span', { class: 'popup-alert-figure popup-alert-fee' }, formatDeduction(sale.fee)),
      h('span', { class: 'popup-alert-you' }, 'You get'),
      h('span', { class: 'popup-alert-payout ext-gold-text' }, formatMoney(sale.payout)),
    ),
    h(
      'div',
      { class: 'popup-alert-timer' },
      h('span', {
        class: 'popup-alert-ring',
        attrs: { 'aria-hidden': 'true' },
        style: { '--ext-share': `${Math.round(share * 100)}%` },
      }),
      h(
        'span',
        { class: 'popup-alert-timer-text' },
        h(
          'span',
          { class: 'popup-alert-countdown', attrs: { 'data-countdown': sale.state.sendBy } },
          formatCountdown(sendBy, now),
        ),
        h('span', { class: 'popup-alert-left' }, `left to send · ${sale.reference}`),
      ),
    ),
    h(
      'div',
      { class: 'popup-alert-actions' },
      h(
        'button',
        {
          class: 'ext-button',
          attrs: {
            type: 'button',
            'data-testid': 'alert-send',
            ...(busy.has(sale.orderId) ? { disabled: '' } : {}),
          },
          on: {
            click: () => {
              actions.sendSale(sale.orderId);
            },
          },
        },
        busy.has(sale.orderId) ? 'Sending' : 'Send now',
      ),
      h(
        'div',
        { class: 'popup-alert-hint' },
        stopped
          ? 'Then confirm in the Steam app.'
          : 'Or wait: it goes out by itself within a minute. Then confirm in the Steam app.',
      ),
    ),
  );
}

function settingsView(
  settings: Settings,
  development: HTMLElement | null,
  actions: PopupActions,
): HTMLElement {
  let current = settings;
  const save = (change: Partial<Settings>) => {
    current = { ...current, ...change };
    actions.saveSettings(current);
  };
  const toggleRow = (
    label: string,
    checked: boolean,
    change: (value: boolean) => Partial<Settings>,
  ) =>
    h(
      'div',
      { class: 'popup-toggle-row' },
      h('span', {}, label),
      switchControl(label, checked, (value) => {
        save(change(value));
      }),
    );
  return h(
    'div',
    { class: 'popup-body popup-settings', attrs: { 'data-testid': 'settings' } },
    h(
      'div',
      { class: 'popup-settings-section' },
      h('div', { class: 'ext-eyebrow popup-settings-label-tight' }, 'Notifications'),
      toggleRow('Item sold', settings.notifyItemSold, (value) => ({ notifyItemSold: value })),
      toggleRow('Buyer accepted', settings.notifyBuyerAccepted, (value) => ({
        notifyBuyerAccepted: value,
      })),
    ),
    h(
      'div',
      { class: 'popup-settings-section popup-settings-steam' },
      h('div', { class: 'ext-eyebrow popup-settings-label-tight' }, 'On Steam pages'),
      toggleRow('Float and price on my inventory', settings.inventoryOverlay, (value) => ({
        inventoryOverlay: value,
      })),
    ),
    development,
    h(
      'div',
      { class: 'popup-settings-section' },
      h(
        'button',
        {
          class: 'popup-disconnect',
          attrs: { type: 'button' },
          on: { click: actions.disconnect },
        },
        'Disconnect',
      ),
    ),
    h(
      'div',
      { class: 'popup-trust' },
      icon('shield', 18),
      h(
        'span',
        {},
        h('b', {}, 'We never see your Steam password.'),
        ' While you sell, Floatline gets a Steam token that ends within a day, to see the offers and trades of your sales. ',
        `v${VERSION}`,
      ),
    ),
  );
}

function pairingView(
  state: Extract<PopupState, { paired: false }>,
  actions: PopupActions,
  problem: string | null,
  prompt: ReplaceQuestion | null,
  development: HTMLElement | null,
): HTMLElement {
  const input = h('input', {
    class: 'popup-code',
    attrs: {
      type: 'text',
      inputmode: 'text',
      autocomplete: 'off',
      spellcheck: 'false',
      maxlength: '12',
      'aria-label': 'Pairing code',
      placeholder: 'ABCD2345',
    },
  });
  const form = h(
    'form',
    {
      class: 'popup-pair-form',
      on: {
        submit: (event) => {
          event.preventDefault();
          actions.pair(input.value);
        },
      },
    },
    input,
    h('button', { class: 'ext-button', attrs: { type: 'submit' } }, 'Pair'),
  );
  return h(
    'div',
    { class: 'popup-body popup-pairing' },
    h('h1', { class: 'popup-pair-title' }, 'Pair with Floatline'),
    h(
      'p',
      { class: 'popup-pair-text' },
      'Sign in on Floatline and choose Connect the extension in Account › Trading setup. The code comes here by itself, or type it below.',
    ),
    form,
    problem === null
      ? null
      : h('p', { class: 'popup-pair-problem', attrs: { role: 'alert' } }, problem),
    agreementNote(state.siteOrigin, 'popup-pair-agreement'),
    prompt === null ? null : replacePrompt(prompt.connectedTo, actions.replace, actions.keep),
    state.disconnectUnconfirmed
      ? h(
          'p',
          { class: 'popup-pair-note', attrs: { 'data-testid': 'disconnect-unconfirmed' } },
          'Floatline could not be told when this extension was disconnected. It may still be connected on Floatline’s side until you disconnect it in Account › Trading setup.',
        )
      : null,
    h(
      'a',
      {
        class: 'ext-button',
        attrs: {
          'data-kind': 'ghost',
          href: siteUrl(state.siteOrigin, SITE_PATHS.accountPairing),
          target: '_blank',
          rel: 'noreferrer',
        },
      },
      'Open Floatline',
    ),
    development,
  );
}

/** The whole popup for one state and view. */
export function renderPopup(
  state: PopupState,
  view: View,
  actions: PopupActions,
  now: Date,
  extras: PopupExtras = {},
): HTMLElement {
  const pairProblem = extras.pairProblem ?? null;
  const notice = extras.notice ?? null;
  const prompt = extras.prompt ?? null;
  const busy = extras.busy ?? new Set<string>();
  const root = h('div', {
    class: 'popup',
    attrs: { 'data-view': state.paired ? view : 'pairing' },
  });
  root.append(header(state, actions, view));
  if (state.paired && notice !== null) {
    root.append(
      h(
        'div',
        {
          class: 'popup-problem',
          attrs: {
            role: notice.tone === 'problem' ? 'alert' : 'status',
            'data-testid': 'popup-notice',
            'data-tone': notice.tone,
          },
        },
        icon(notice.tone === 'problem' ? 'danger' : 'check', 14),
        h('span', {}, notice.message),
        notice.fallback === null
          ? null
          : fallbackButton(notice.fallback.orderId, notice.fallback.to, actions),
      ),
    );
  }
  const development = extras.development ?? null;
  if (!state.paired) {
    root.append(pairingView(state, actions, pairProblem, prompt, development));
    return root;
  }
  if (view === 'settings') {
    root.append(settingsView(state.settings, development, actions));
    return root;
  }
  if (view === 'alert' && state.alert !== null) {
    const stopped = isStopped(state, state.alert.orderId);
    root.append(alertView(state.alert, actions, now, { busy, stopped }));
    return root;
  }
  root.append(overview(state, actions, now, busy), footer(actions));
  return root;
}

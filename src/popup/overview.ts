/** Everything in one place: who sells here, whether all is well, the one thing that needs the seller, and their sales. */
import type { ExtensionPopupResponse, SellerSale } from '../contract.ts';
import { stageOf } from '../sale/stage.ts';
import { countdown, icon } from '../ui/components.ts';
import type { Icon } from '../ui/components.ts';
import { h } from '../ui/dom.ts';
import type { Child } from '../ui/dom.ts';
import { formatMoney, formatTime } from '../ui/format.ts';
import { avatar, button, iconTile } from './parts.ts';
import { isStopped, leftoversOf, matterOf, salesList } from './sales.ts';
import { isHidden } from './trouble-view.ts';
import type { Drawing, Paired } from './types.ts';

function accountRow(state: Paired, { seller, available }: ExtensionPopupResponse): HTMLElement {
  const same = state.steam === 'found';
  return h(
    'div',
    { class: 'popup-account' },
    avatar(36, seller.displayName, seller.avatarUrl),
    h(
      'span',
      { class: 'popup-account-text' },
      h('span', { class: 'popup-account-name' }, seller.displayName ?? 'Your account'),
      h(
        'span',
        { class: 'popup-account-steam' },
        same ? icon('check', 12) : null,
        same ? 'Same Steam account as Floatline' : 'Steam is not answering',
      ),
    ),
    h(
      'span',
      { class: 'popup-balance' },
      h('span', { class: 'popup-balance-label' }, 'Balance'),
      h(
        'span',
        { class: 'popup-balance-amount', attrs: { 'data-testid': 'balance' } },
        formatMoney(available),
      ),
    ),
  );
}

type Tone = 'mint' | 'gold' | 'coral' | 'none';

function tile(label: string, tone: Tone, value: string): HTMLElement {
  return h(
    'span',
    { class: 'popup-tile' },
    h('span', { class: 'popup-tile-label' }, label),
    h('span', { class: 'popup-tile-value', attrs: { 'data-tone': tone } }, value),
  );
}

function listingsTile({ steam, liveListings: live }: ExtensionPopupResponse): HTMLElement {
  if (live === 0) return tile('Listings', 'none', 'None');
  if (isHidden(steam)) return tile('Listings', 'coral', 'Hidden');
  return tile('Listings', 'mint', live === null ? 'Live' : `Live · ${String(live)}`);
}

/** All is well here, or the seller would see what is not (`troubleOf`): only Steam may still be silent. */
function tiles(state: Paired, popup: ExtensionPopupResponse): HTMLElement {
  return h(
    'div',
    { class: 'popup-tiles' },
    state.steam === 'found'
      ? tile('Steam', 'mint', 'Signed in')
      : tile('Steam', 'gold', 'No answer'),
    tile('Trade link', 'mint', 'Valid'),
    tile('Steam Guard', 'mint', 'Mobile'),
    listingsTile(popup),
  );
}

interface Need {
  readonly icon: Icon;
  readonly title: string;
  readonly sub: readonly Child[];
  /** The sale it leads to; null where there is nothing to press. */
  readonly sale: string | null;
  readonly testId?: string;
}

const offers = (count: number) => `${String(count)} ${count === 1 ? 'offer' : 'offers'}`;

/** The one thing that needs the seller, the most pressing first; or what the extension waits for. */
function needOf(state: Paired, popup: ExtensionPopupResponse, now: Date): Need | null {
  const { sales, steam } = popup;
  const at = (sale: SellerSale) => stageOf(sale, state.follow[sale.orderId]);
  const soonest = (some: readonly SellerSale[], until: (sale: SellerSale) => string | null) =>
    [...some].sort(
      (a, b) => Date.parse(until(a) ?? a.placedAt) - Date.parse(until(b) ?? b.placedAt),
    )[0];

  const leftovers = leftoversOf(state).length;
  const toCancel = sales.filter((sale) => at(sale) === 'to_cancel' && isStopped(state, sale));
  if (leftovers + toCancel.length > 0) {
    return {
      icon: 'danger',
      title: `Cancel ${offers(leftovers + toCancel.length)}`,
      sub: ['So nobody can take the skin'],
      sale: leftovers === 0 ? (toCancel[0]?.orderId ?? null) : null,
    };
  }
  const sendBy = ({ state: is }: SellerSale) => (is.state === 'to_send' ? is.sendBy : null);
  const notSent = sales.filter((sale) => at(sale) === 'to_send' && matterOf(state, sale) !== null);
  const send = soonest(notSent, sendBy);
  if (send !== undefined) {
    const until = sendBy(send);
    return {
      icon: 'danger',
      title:
        notSent.length === 1
          ? '1 offer did not go out'
          : `${offers(notSent.length)} did not go out`,
      sub: [
        send.item.name,
        ...(until === null ? [] : [' · send within ', countdown(until, now, 'short')]),
      ],
      sale: send.orderId,
    };
  }
  const acceptBy = ({ state: is }: SellerSale) => (is.state === 'sent' ? is.acceptBy : null);
  const toConfirm = sales.filter((sale) => at(sale) === 'confirm');
  const confirm = soonest(toConfirm, acceptBy);
  if (confirm !== undefined) {
    const until = acceptBy(confirm);
    const byEmail = confirm.state.state === 'sent' && confirm.state.confirmation === 'email';
    return {
      icon: 'phone',
      title: `Confirm ${offers(toConfirm.length)} ${byEmail ? 'from Steam’s email' : 'in the Steam app'}`,
      sub: [
        confirm.item.name,
        ...(until === null ? [] : [' · within ', countdown(until, now, 'short')]),
      ],
      sale: confirm.orderId,
    };
  }
  if (state.steam === 'unavailable') {
    return {
      icon: 'refresh',
      title: 'Steam is not answering',
      sub: ['We try again by ourselves'],
      sale: null,
    };
  }
  if (steam?.state === 'refused') {
    return {
      icon: 'refresh',
      title: 'Steam does not accept your sign-in right now',
      sub: ['We try again by ourselves'],
      sale: null,
      testId: 'steam-refused',
    };
  }
  return null;
}

function needCard({ icon: name, title, sub, sale, testId }: Need, drawing: Drawing): HTMLElement {
  const inside = [
    iconTile(name, 17),
    h(
      'span',
      { class: 'popup-need-text' },
      h('span', { class: 'popup-need-title' }, title),
      h('span', { class: 'popup-need-sub' }, ...sub),
    ),
  ];
  const attrs = { 'data-testid': testId ?? 'need' };
  return sale === null
    ? h('div', { class: 'popup-need', attrs: { ...attrs, role: 'status' } }, ...inside)
    : h(
        'button',
        {
          class: 'popup-need',
          attrs: { ...attrs, type: 'button' },
          on: {
            click: () => {
              drawing.actions.showView({ sale });
            },
          },
        },
        ...inside,
        h('span', { class: 'popup-need-go', attrs: { 'aria-hidden': 'true' } }, '›'),
      );
}

/** The seller's own pause, and its way out. */
function pausedStrip(until: string, { actions }: Drawing): HTMLElement {
  return h(
    'div',
    {
      class: 'popup-strip popup-paused',
      attrs: { role: 'status', 'data-testid': 'paused', 'data-tone': 'gray' },
    },
    icon('clock', 16),
    h('span', {}, `You paused sending until ${formatTime(new Date(until))}.`),
    button(
      'small',
      'Resume',
      () => {
        actions.pause(false);
      },
      { testId: 'resume' },
    ),
  );
}

export function overview(
  state: Paired,
  popup: ExtensionPopupResponse,
  drawing: Drawing,
): HTMLElement {
  const need = needOf(state, popup, drawing.now);
  return h(
    'div',
    { class: 'popup-body', attrs: { 'data-testid': 'overview' } },
    accountRow(state, popup),
    tiles(state, popup),
    need === null ? null : needCard(need, drawing),
    state.pausedUntil === null ? null : pausedStrip(state.pausedUntil, drawing),
    ...salesList(state, popup.sales, drawing),
  );
}

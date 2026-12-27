/**
 * The toolbar popup, drawn from what the background worker answers: the seller's open sales with what
 * following them on Steam found, one sale step by step, what stands in the way of them, the settings, and linking
 * when the extension is not linked. Drawing only: every action is a callback.
 */
import type { SellerSale } from '../contract.ts';
import type { PopupState } from '../messages.ts';
import { isSignIn, troubleOf } from '../sale/trouble.ts';
import { icon } from '../ui/components.ts';
import { h } from '../ui/dom.ts';
import { linkingView } from './linking-view.ts';
import { overview } from './overview.ts';
import { checkedAgo, fallbackButton, footer, header, settingsHeader } from './parts.ts';
import type { Status } from './parts.ts';
import { saleView, statusOf } from './sale-view.ts';
import { needsPress } from './sales.ts';
import { settingsView } from './settings-view.ts';
import { noAnswerView, reconnectingView, troubleView } from './trouble-view.ts';
import type { Drawing, Notice, Paired, PopupActions, PopupExtras, View } from './types.ts';

export { VERSION } from './parts.ts';
export type { Notice, PopupActions, PopupExtras, ReplaceQuestion, View } from './types.ts';

/** Steam's sent offers page; Steam sends `/my/` to the signed-in seller's own profile. */
export const STEAM_SENT_OFFERS_URL = 'https://steamcommunity.com/my/tradeoffers/sent/';

/** What one state is drawn as, under and between the frame's two bars. */
interface Drawn {
  readonly name: string;
  readonly status: Status;
  readonly body: HTMLElement;
  readonly foot: HTMLElement | null;
  /** Something stands in the seller's way: the top bar is red. */
  readonly wrong?: boolean;
  readonly inSale?: boolean;
}

function drawnOf(state: Paired, view: View, drawing: Drawing): Drawn {
  const { popup } = state;
  if (popup === null) {
    return {
      ...{ name: 'no-answer', wrong: true, foot: null },
      status: { tone: 'coral', label: 'Not connected' },
      body: noAnswerView(state, drawing),
    };
  }
  const chosen =
    typeof view === 'object' ? popup.sales.find(({ orderId }) => orderId === view.sale) : undefined;
  if (chosen !== undefined) {
    return {
      ...{ name: 'sale', inSale: true, foot: null },
      status: statusOf(state, chosen),
      body: saleView(state, chosen, drawing),
    };
  }
  const trouble = troubleOf(state.steam, {
    readiness: popup.seller.readiness,
    steam: popup.steam,
  });
  if (trouble !== null && isSignIn(trouble) && state.renewing) {
    const since = popup.steam !== null && 'since' in popup.steam ? popup.steam.since : null;
    const seen = since === null ? drawing : { ...drawing, checkedAt: new Date(since) };
    return {
      name: 'reconnecting',
      status: { tone: 'gold', label: 'Reconnecting' },
      body: reconnectingView(popup, drawing),
      foot: footer(
        'gold',
        drawing,
        since === null ? 'Checked ' : 'Last seen ',
        ...checkedAgo(seen),
      ),
    };
  }
  if (trouble !== null) {
    return {
      ...{ name: 'trouble', wrong: true },
      status: { tone: 'coral', label: 'Action needed' },
      body: troubleView(state, popup, trouble, drawing),
      foot: footer('coral', drawing, 'Checked Steam ', ...checkedAgo(drawing)),
    };
  }
  const answers = state.steam === 'found';
  return {
    name: 'overview',
    status: overviewStatus(state, popup.sales),
    body: overview(state, popup, drawing),
    foot: answers
      ? footer('mint', drawing, 'This browser sends · checked ', ...checkedAgo(drawing))
      : footer('gold', drawing, 'Checked Steam ', ...checkedAgo(drawing)),
  };
}

function overviewStatus(state: Paired, sales: readonly SellerSale[]): Status {
  if (needsPress(state, sales)) return { tone: 'coral', label: 'Action needed' };
  if (state.pausedUntil !== null) return { tone: 'neutral', label: 'Paused' };
  return state.steam === 'found'
    ? { tone: 'mint', label: 'Active' }
    : { tone: 'gold', label: 'Reconnecting' };
}

function noticeStrip({ tone, message, fallback }: Notice, actions: PopupActions): HTMLElement {
  return h(
    'div',
    {
      class: 'popup-strip popup-notice',
      attrs: {
        role: tone === 'problem' ? 'alert' : 'status',
        'data-testid': 'popup-notice',
        'data-tone': tone === 'problem' ? 'coral' : 'mint',
      },
    },
    icon(tone === 'problem' ? 'danger' : 'check', 16),
    h('span', {}, message),
    fallback === null ? null : fallbackButton(fallback.orderId, fallback.to, actions),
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
  const frame = (name: string, ...parts: readonly (HTMLElement | null)[]) =>
    h('div', { class: 'popup', attrs: { 'data-view': name } }, ...parts);
  if (view === 'settings') {
    const settings = settingsView(state, extras.development ?? null, actions);
    return frame('settings', settingsHeader(actions), settings);
  }
  if (!state.paired) {
    const status: Status = { tone: 'neutral', label: 'Not linked' };
    const top = header(status, actions, { inSale: false, wrong: false });
    return frame('linking', top, linkingView(state, actions, extras));
  }
  const drawing: Drawing = {
    ...{ actions, now },
    checkedAt: extras.checkedAt ?? now,
    busy: extras.busy ?? new Set(),
  };
  const { name, status, body, foot, wrong, inSale } = drawnOf(state, view, drawing);
  return frame(
    name,
    header(status, actions, { inSale: inSale === true, wrong: wrong === true }),
    extras.notice === null || extras.notice === undefined
      ? null
      : noticeStrip(extras.notice, actions),
    body,
    foot,
  );
}

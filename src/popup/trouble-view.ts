/**
 * What stands in the way of the seller's sales, with its one way out and what it blocks; and the half minute in which the
 * extension gets a new Steam session by itself.
 */
import type { ExtensionPopupResponse, SellerSale, SteamSight } from '../contract.ts';
import type { Trouble } from '../sale/trouble.ts';
import { chip, countdown, icon } from '../ui/components.ts';
import { h } from '../ui/dom.ts';
import type { Child } from '../ui/dom.ts';
import { formatDateTime, formatSpan } from '../ui/format.ts';
import { button, eyebrow, textButton } from './parts.ts';
import { needsPress, salesList } from './sales.ts';
import type { Drawing, Paired, PopupActions } from './types.ts';

interface Words {
  readonly title: string;
  readonly text: readonly Child[];
  readonly press: HTMLElement | null;
  readonly instead?: HTMLElement;
}

const CANNOT_SEND = 'We can’t send offers for your sales.';

function wordsOf(trouble: Trouble, name: string | null, actions: PopupActions): Words {
  const seller = name === null ? 'your account' : h('b', {}, name);
  const openSteam = (label: string) =>
    button('gold', label, actions.openSteam, { testId: 'open-steam' });
  if (trouble.kind === 'step') {
    const add = trouble.step === 'tradeLink';
    return {
      title: add ? 'Your Steam trade link is missing' : 'Steam Guard is not confirmed',
      text: ['Your skins can’t go on sale without it.'],
      press: button(
        'gold',
        add ? 'Add it on Floatline' : 'Confirm it on Floatline',
        actions.openTradingSetup,
      ),
    };
  }
  switch (trouble.account) {
    case 'other_account':
      return {
        title: 'Steam is signed in to another account',
        text: [
          'Floatline is linked to ',
          seller,
          `, but Steam in this browser uses another account. ${CANNOT_SEND}`,
        ],
        press: openSteam('Open Steam'),
        instead: textButton('Unlink', actions.disconnect),
      };
    case 'signed_out':
      return {
        title: 'Steam is signed out in this browser',
        text: ['Sign in as ', seller, `. Until then ${lower(CANNOT_SEND)}`],
        press: openSteam('Open Steam and sign in'),
      };
    case 'ended':
      return {
        title: 'Your Steam session ended',
        text: [`Open Steam to get it back. Until then ${lower(CANNOT_SEND)}`],
        press: openSteam('Open Steam'),
      };
    case 'unreadable':
      return {
        title: 'Cannot read your Steam session',
        text: [`Steam answers in a way this version does not know. ${CANNOT_SEND}`],
        press: null,
      };
  }
}

const lower = (sentence: string) => `${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`;

function card(
  tone: 'coral' | 'gold',
  title: string,
  text: readonly Child[],
  ...rest: readonly Child[]
): HTMLElement {
  return h(
    'section',
    { class: 'popup-card', attrs: { 'data-tone': tone } },
    h(
      'div',
      { class: 'popup-card-head' },
      icon(tone === 'coral' ? 'danger' : 'refresh', 22),
      h(
        'span',
        { class: 'popup-card-words' },
        h('h1', { class: 'popup-card-title' }, title),
        h('span', { class: 'popup-card-text' }, ...text),
      ),
    ),
    ...rest,
  );
}

/** Where buyers do not see the seller's listings, and since when: null while they do, or when there are none. */
export function hiddenListings(
  { steam, liveListings }: Pick<ExtensionPopupResponse, 'steam' | 'liveListings'>,
  now: Date,
): HTMLElement | null {
  if (!isHidden(steam) || liveListings === 0) return null;
  const listings =
    liveListings === null
      ? 'Your listings are hidden'
      : liveListings === 1
        ? '1 listing hidden'
        : `${String(liveListings)} listings hidden`;
  return h(
    'section',
    { class: 'popup-hidden', attrs: { 'data-testid': 'listings-hidden' } },
    h(
      'span',
      { class: 'popup-hidden-head' },
      h('span', { class: 'popup-hidden-title' }, listings),
      chip('coral', `Offline ${formatSpan(new Date(steam.since), now)}`),
    ),
    h(
      'span',
      { class: 'popup-hidden-text' },
      'Buyers don’t see them while we’re offline. They come back by themselves when we reconnect.',
    ),
  );
}

export function isHidden(
  steam: SteamSight | null,
): steam is Extract<SteamSight, { hidden: boolean }> {
  return steam !== null && 'hidden' in steam && steam.hidden;
}

/** The offers that cannot go meanwhile, and when the first of them is late. */
function waitingStrip(sales: readonly SellerSale[], now: Date): HTMLElement | null {
  const deadlines = sales.flatMap(({ state }) => (state.state === 'to_send' ? [state.sendBy] : []));
  const first = [...deadlines].sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  if (first === undefined) return null;
  const one = deadlines.length === 1;
  return h(
    'div',
    { class: 'popup-strip', attrs: { 'data-tone': 'coral', 'data-testid': 'waiting' } },
    icon('clock', 16),
    h(
      'span',
      {},
      one
        ? '1 sale is waiting. Send it within '
        : `${String(deadlines.length)} sales are waiting. Send the first within `,
      countdown(first, now),
      ' or it’s canceled, and can cost you a strike.',
    ),
  );
}

function check(
  tone: 'mint' | 'gold',
  name: string,
  words: string,
  press: HTMLElement | null = null,
): HTMLElement {
  return h(
    'li',
    { class: 'popup-check' },
    h('span', { class: 'popup-check-dot', attrs: { 'data-tone': tone, 'aria-hidden': 'true' } }),
    h(
      'span',
      { class: 'popup-check-text' },
      h('span', { class: 'popup-check-name' }, name),
      h('span', { class: 'popup-check-words', attrs: { 'data-tone': tone } }, words),
    ),
    press,
  );
}

function otherChecks(
  trouble: Trouble,
  { seller }: ExtensionPopupResponse,
  { actions }: Drawing,
): HTMLElement {
  const missing = seller.readiness.state === 'ready' ? [] : seller.readiness.steps;
  const main = trouble.kind === 'step' ? trouble.step : null;
  const as = seller.displayName === null ? '' : ` as ${seller.displayName}`;
  const step = (name: 'tradeLink' | 'steamGuard', label: string, ok: string, press: string) =>
    name === main
      ? null
      : missing.includes(name)
        ? check(
            'gold',
            label,
            'Needed to sell',
            button('small-gold', press, actions.openTradingSetup),
          )
        : check('mint', label, ok);
  return h(
    'section',
    { class: 'popup-checks' },
    eyebrow('Other checks'),
    h(
      'ul',
      {},
      main === null ? null : check('mint', 'Steam', `Signed in${as}`),
      step('tradeLink', 'Trade link', 'Valid · watching for changes: soon', 'Add'),
      step('steamGuard', 'Steam Guard', 'Mobile authenticator on', 'Confirm'),
    ),
  );
}

export function troubleView(
  state: Paired,
  popup: ExtensionPopupResponse,
  trouble: Trouble,
  drawing: Drawing,
): HTMLElement {
  const { title, text, press, instead } = wordsOf(
    trouble,
    popup.seller.displayName,
    drawing.actions,
  );
  const sales = salesList(state, popup.sales, drawing);
  const checks = otherChecks(trouble, popup, drawing);
  return h(
    'div',
    { class: 'popup-body popup-scroll popup-trouble', attrs: { 'data-testid': 'trouble' } },
    card('coral', title, text, press, instead ?? null),
    hiddenListings(popup, drawing.now),
    trouble.kind === 'steam' ? waitingStrip(popup.sales, drawing.now) : null,
    // A sale that asks something of the seller comes before the checks that ask nothing.
    ...(needsPress(state, popup.sales) ? [...sales, checks] : [checks, ...sales]),
  );
}

/** Steam's own page is open behind the seller's tab, and brings the session back or does not. */
export function reconnectingView(popup: ExtensionPopupResponse, drawing: Drawing): HTMLElement {
  const { steam } = popup;
  const safe = [
    'Offers already sent stay open',
    'Late offers are canceled when this browser is back',
    ...(steam?.state === 'read' && (popup.liveListings ?? 0) > 0
      ? [`Your listings stay live until ${formatDateTime(new Date(steam.until))}`]
      : []),
    'Your money and finished sales are safe',
  ];
  return h(
    'div',
    { class: 'popup-body popup-scroll popup-trouble', attrs: { 'data-testid': 'reconnecting' } },
    card('gold', 'Reconnecting to Steam', [
      'Your Steam session ended, so we’re getting a new one. This usually takes a few seconds.',
    ]),
    hiddenListings(popup, drawing.now),
    h(
      'section',
      { class: 'popup-checks' },
      eyebrow('While offline'),
      h(
        'ul',
        {},
        ...safe.map((words) => h('li', { class: 'popup-safe' }, icon('check', 15), words)),
      ),
    ),
    h(
      'div',
      { class: 'popup-pinned' },
      button('gold', 'Open Steam and sign in', drawing.actions.openSteam, { testId: 'open-steam' }),
      h('span', { class: 'popup-hint' }, 'Not back in a minute? We’ll show what to fix.'),
    ),
  );
}

/** Floatline itself did not answer: nothing of the seller's is known. */
export function noAnswerView({ problem }: Paired, { actions }: Drawing): HTMLElement {
  return h(
    'div',
    { class: 'popup-body popup-scroll popup-trouble', attrs: { role: 'alert' } },
    card(
      'coral',
      'Floatline did not answer',
      [problem?.message ?? 'Try again in a moment.'],
      button('gold', 'Try again', actions.refresh),
    ),
  );
}

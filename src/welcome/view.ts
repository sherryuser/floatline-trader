/**
 * The welcome page, opened once after install: linking with Floatline, whether Steam in this browser is the seller's
 * account, that offers go out by themselves, and the icon pinned. The first two fill in by themselves once the site has
 * handed the extension its pairing code.
 */
import type { SellerStep } from '../contract.ts';
import type { PopupState, SteamAccountState } from '../messages.ts';
import { VERSION } from '../popup/parts.ts';
import { chip, icon, logo, replacePrompt } from '../ui/components.ts';
import type { Icon } from '../ui/components.ts';
import { SITE_PATHS, siteUrl } from '../site-paths.ts';
import { codeForm } from '../ui/code-form.ts';
import type { CodeFormActions } from '../ui/code-form.ts';
import { h } from '../ui/dom.ts';

export interface WelcomeActions extends CodeFormActions {
  readonly finish: () => void;
}

type Mark = 'done' | 'now' | 'next';

function step(
  mark: Mark,
  number: number,
  title: string,
  ...body: readonly (HTMLElement | null)[]
): HTMLElement {
  return h(
    'li',
    {
      class: 'step',
      attrs: {
        'data-mark': mark,
        'data-done': String(mark === 'done'),
        ...(mark === 'now' ? { 'aria-current': 'step' } : {}),
      },
    },
    h(
      'span',
      { class: 'step-mark', attrs: { 'aria-hidden': 'true' } },
      mark === 'done' ? '✓' : String(number),
    ),
    h('div', { class: 'step-body' }, h('h2', { class: 'step-title' }, title), ...body),
  );
}

function words(...parts: readonly string[]): HTMLElement {
  return h('p', { class: 'step-text' }, parts.join(' '));
}

function linkStep(
  state: PopupState,
  actions: WelcomeActions,
  problem: string | null,
  prompt: { readonly connectedTo: string | null } | null,
): HTMLElement {
  if (state.paired) {
    const name = state.popup?.seller.displayName ?? null;
    return step(
      'done',
      1,
      'Floatline account linked',
      name === null ? null : words(`Signed in as ${name}.`),
      prompt === null ? null : replacePrompt(prompt.connectedTo, actions.replace, actions.keep),
    );
  }
  return step(
    'now',
    1,
    'Link your Floatline account',
    words(
      'Sign in on Floatline and choose Connect the extension in Account › Trading setup. The code comes here by itself.',
    ),
    h(
      'a',
      {
        class: 'ext-button step-press',
        attrs: {
          href: siteUrl(state.siteOrigin, SITE_PATHS.accountPairing),
          target: '_blank',
          rel: 'noreferrer',
        },
      },
      'Connect on Floatline',
    ),
    codeForm(state.siteOrigin, actions, problem, prompt),
  );
}

/** What stands between this browser's Steam and the seller's sales; null when it is their account. */
function steamHere(account: SteamAccountState, name: string | null): string | null {
  const as = name ?? 'the account you sell from';
  switch (account) {
    case 'found':
      return null;
    case 'not_checked':
      return 'Steam not checked yet.';
    case 'signed_out':
      return `Steam is signed out in this browser: sign in as ${as}.`;
    case 'other_account':
      return `Another Steam account in this browser: sign in as ${as}.`;
    case 'ended':
      return 'Your Steam session ended: open Steam.';
    case 'unreadable':
      return 'Cannot read your Steam session.';
    case 'unavailable':
      return 'Steam is not answering.';
  }
}

const STILL: Readonly<Record<Exclude<SellerStep, 'extension'>, string>> = {
  tradeLink: 'Add your trade link on Floatline.',
  steamGuard: 'Confirm Steam Guard on Floatline.',
};

function steamStep(state: PopupState, ready: boolean): HTMLElement {
  if (!state.paired) {
    return step('next', 2, 'Steam in this browser', words('Checked once you are linked.'));
  }
  if (state.popup === null) {
    return step(
      'now',
      2,
      'Steam in this browser',
      words(state.problem?.message ?? 'Floatline did not answer.'),
    );
  }
  const { displayName: name, readiness } = state.popup.seller;
  if (ready) {
    const account = name === null ? 'The same account.' : `Same account: ${name}.`;
    return step(
      'done',
      2,
      'Steam found in this browser',
      words(account, 'Steam Guard Mobile is on.'),
    );
  }
  const missing = readiness.state === 'ready' ? [] : readiness.steps;
  const wrong = steamHere(state.steam, name);
  return step(
    'now',
    2,
    wrong === null ? 'Steam found in this browser' : 'Steam in this browser',
    words(
      ...(wrong === null ? [] : [wrong]),
      ...missing.flatMap((one) => (one === 'extension' ? [] : [STILL[one]])),
    ),
  );
}

function pinPicture(): HTMLElement {
  return h(
    'span',
    { class: 'pin', attrs: { 'aria-hidden': 'true' } },
    h('span', { class: 'pin-puzzle' }, icon('widget', 14)),
    h('span', { class: 'pin-then' }, '›'),
    h(
      'span',
      { class: 'pin-row' },
      logo(13),
      'Floatline Trader',
      h('span', { class: 'pin-press' }, 'Pin'),
    ),
  );
}

function does(
  name: Icon,
  title: string,
  text: string,
  side: HTMLElement | null = null,
): HTMLElement {
  return h(
    'li',
    { class: 'does' },
    h('span', { class: 'does-icon' }, icon(name, 19)),
    h(
      'span',
      { class: 'does-text' },
      h('span', { class: 'does-title' }, title, side),
      h('span', { class: 'does-sub' }, text),
    ),
  );
}

function sure(name: Icon, text: string): HTMLElement {
  return h('li', { class: 'sure' }, icon(name, 16), text);
}

export function renderWelcome(
  state: PopupState,
  actions: WelcomeActions,
  problem: string | null,
  prompt: { readonly connectedTo: string | null } | null = null,
): HTMLElement {
  const ready =
    state.paired && state.steam === 'found' && state.popup?.seller.readiness.state === 'ready';
  return h(
    'main',
    { class: 'welcome' },
    h(
      'div',
      { class: 'left' },
      h(
        'div',
        { class: 'left-inside' },
        h('p', { class: 'eyebrow' }, `Installed · version ${VERSION}`),
        h('h1', {}, 'Three checks and you’re ready'),
        h('p', { class: 'lead' }, 'Takes about a minute.'),
        h(
          'ol',
          { class: 'steps' },
          linkStep(state, actions, problem, prompt),
          steamStep(state, ready),
          step(
            ready ? 'done' : 'next',
            3,
            'Offers go out by themselves',
            words(
              'Within a minute of a sale. Confirm each one in the Steam app: check the item and who it goes to.',
            ),
            words(
              'Keep this browser open to sell. No daily sign-in: once a day a Steam page may open behind your tab and close by itself.',
            ),
          ),
          step(
            ready ? 'now' : 'next',
            4,
            'Pin Floatline to your toolbar',
            words('So you see when something needs you.'),
            pinPicture(),
          ),
        ),
        h(
          'div',
          { class: 'finish' },
          h(
            'button',
            {
              class: 'ext-button finish-press',
              attrs: { type: 'button', 'data-testid': 'finish-setup' },
              on: { click: actions.finish },
            },
            'Finish setup',
          ),
          h('span', { class: 'finish-note' }, 'You can close this tab afterward.'),
        ),
      ),
    ),
    h(
      'aside',
      { class: 'right' },
      h(
        'div',
        { class: 'right-inside' },
        h('h2', { class: 'eyebrow' }, 'What it does'),
        h(
          'ul',
          { class: 'does-list' },
          does(
            'plane',
            'Sends your sale offers',
            'Only the sold skin, to the right buyer, within the 12-hour window.',
          ),
          does(
            'shield',
            'Checks offers you receive',
            'Compares item, float, pattern and stickers with your order before you accept.',
            chip('muted', 'Soon'),
          ),
          does(
            'sell',
            'Keeps your listings live',
            'While it’s connected, your Market listings can sell. Offline for about a day, they hide until it is back.',
          ),
        ),
        h('hr'),
        h(
          'ul',
          { class: 'sure-list' },
          sure('lock', 'No Steam password or API key'),
          sure('check', 'Trades only for your Floatline sales'),
          sure('check', 'Pause or remove it any time'),
        ),
      ),
    ),
  );
}

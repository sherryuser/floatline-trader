/**
 * The welcome page, opened once after install: pair with Floatline, whether Steam in this browser is
 * the seller's account, and that offers go out by themselves. Steps one and two fill in by themselves
 * once the site has handed the extension its pairing code.
 */
import { agreementNote } from '../agreement.ts';
import type { PopupState, SteamAccountState } from '../messages.ts';
import { chip, icon, medallion, replacePrompt } from '../ui/components.ts';
import { SITE_PATHS, siteUrl } from '../site-paths.ts';
import { h } from '../ui/dom.ts';

export interface WelcomeActions {
  readonly pair: (code: string) => void;
  readonly replace: () => void;
  readonly keep: () => void;
  readonly finish: () => void;
}

function step(
  mark: 'done' | number,
  active: boolean,
  title: string,
  ...body: (HTMLElement | string | null)[]
): HTMLElement {
  return h(
    'div',
    {
      class: 'step',
      attrs: { 'data-active': String(active), 'data-done': String(mark === 'done') },
    },
    h(
      'span',
      { class: 'step-mark', attrs: { 'aria-hidden': 'true' } },
      mark === 'done' ? '✓' : String(mark),
    ),
    h('div', { class: 'step-body' }, h('div', { class: 'step-title' }, title), ...body),
  );
}

function pairForm(
  actions: WelcomeActions,
  siteOrigin: string,
  problem: string | null,
): HTMLElement {
  const input = h('input', {
    class: 'code',
    attrs: {
      type: 'text',
      autocomplete: 'off',
      spellcheck: 'false',
      maxlength: '12',
      'aria-label': 'Pairing code',
      placeholder: 'ABCD2345',
    },
  });
  return h(
    'div',
    {},
    h(
      'form',
      {
        class: 'pair-form',
        on: {
          submit: (event) => {
            event.preventDefault();
            actions.pair(input.value);
          },
        },
      },
      input,
      h('button', { class: 'ext-button', attrs: { type: 'submit' } }, 'Pair'),
      h(
        'a',
        {
          class: 'ext-button',
          attrs: {
            'data-kind': 'ghost',
            href: siteUrl(siteOrigin, SITE_PATHS.accountPairing),
            target: '_blank',
            rel: 'noreferrer',
          },
        },
        'Open Floatline',
      ),
    ),
    problem === null ? null : h('p', { class: 'problem', attrs: { role: 'alert' } }, problem),
    agreementNote(siteOrigin, 'agreement'),
  );
}

/** What stands between this browser's Steam and the seller's sales; null when it is their account. */
function steamHere(account: SteamAccountState, name: string | null): string | null {
  const as = name ?? 'the account you sell from';
  switch (account) {
    case 'found':
      return null;
    case 'not_checked':
      return 'Steam not checked';
    case 'signed_out':
      return `Steam is signed out in this browser: sign in as ${as}`;
    case 'other_account':
      return `Another Steam account in this browser: sign in as ${as}`;
    case 'ended':
      return 'Your Steam session ended: open Steam';
    case 'unreadable':
      return 'Cannot read your Steam session';
    case 'unavailable':
      return 'Steam not answering';
  }
}

export function renderWelcome(
  state: PopupState,
  actions: WelcomeActions,
  problem: string | null,
  prompt: { readonly connectedTo: string | null } | null = null,
): HTMLElement {
  const paired = state.paired && state.popup !== null;
  const seller = state.paired ? (state.popup?.seller ?? null) : null;
  const steps = seller === null || seller.readiness.state === 'ready' ? [] : seller.readiness.steps;
  const steamParts = [
    seller?.displayName ?? null,
    steps.includes('steamGuard') ? 'Steam Guard needed' : 'Steam Guard on',
    steps.includes('tradeLink') ? 'trade link needed' : 'trade link saved',
  ].filter((part): part is string => part !== null);
  const browserSteam = steamHere(
    state.paired ? state.steam : 'not_checked',
    seller?.displayName ?? null,
  );
  const steamReady =
    paired &&
    !steps.includes('steamGuard') &&
    !steps.includes('tradeLink') &&
    browserSteam === null;

  return h(
    'main',
    { class: 'welcome' },
    h(
      'div',
      { class: 'left' },
      h(
        'div',
        { class: 'brand' },
        medallion(30, 8),
        h('span', { class: 'brand-word' }, 'FLOATLINE'),
      ),
      h(
        'h1',
        {},
        'Three steps and',
        h('br'),
        h('span', { class: 'ext-gold-text' }, 'you’re ready to sell.'),
      ),
      h(
        'p',
        { class: 'lead' },
        'The extension sends your sale offers on Steam from this browser and follows each one to the trade, so buyers get their item and you get paid.',
      ),
      step(
        paired ? 'done' : 1,
        !paired,
        paired ? 'Paired with Floatline' : 'Pair with Floatline',
        paired
          ? h(
              'div',
              {},
              h('div', { class: 'step-text' }, seller?.displayName ?? 'Your Floatline account'),
              prompt === null
                ? null
                : h(
                    'div',
                    { class: 'welcome-replace' },
                    replacePrompt(prompt.connectedTo, actions.replace, actions.keep),
                  ),
            )
          : h(
              'div',
              {},
              h(
                'div',
                { class: 'step-text' },
                'Sign in on Floatline and choose Connect the extension in Account › Trading setup. The code comes here by itself, or type it below.',
              ),
              pairForm(actions, state.siteOrigin, problem),
            ),
      ),
      step(
        steamReady ? 'done' : 2,
        false,
        paired
          ? steamReady
            ? 'Steam account found'
            : 'Steam account needs a step'
          : 'Steam account',
        h(
          'div',
          { class: 'step-text' },
          paired
            ? [...steamParts, ...(browserSteam === null ? [] : [browserSteam])].join(' · ')
            : 'Fills in once the extension is paired.',
        ),
      ),
      step(
        3,
        paired,
        'Offers go out by themselves',
        h(
          'div',
          { class: 'step-text' },
          'As soon as an item sells. Confirm each one in the Steam app: check the item and who it goes to.',
        ),
        h(
          'div',
          { class: 'step-text' },
          'Keep this browser open to sell. No daily sign-in: once a day a Steam page may open behind your tab and close by itself.',
        ),
        h(
          'div',
          { class: 'step-actions' },
          h(
            'button',
            {
              class: 'ext-button',
              attrs: { type: 'button', 'data-testid': 'finish-setup' },
              on: { click: actions.finish },
            },
            'Finish setup',
          ),
        ),
      ),
    ),
    h(
      'div',
      { class: 'right' },
      h('div', { class: 'right-vignette' }),
      h(
        'div',
        { class: 'pin' },
        h('span', { class: 'pin-line' }),
        h('span', { class: 'pin-hint' }, icon('star', 15), 'Pin Floatline to your toolbar'),
      ),
      h(
        'div',
        { class: 'preview' },
        h('iframe', {
          attrs: { src: 'popup.html?preview', title: 'The Floatline popup', tabindex: '-1' },
        }),
      ),
      h(
        'div',
        { class: 'trust' },
        chip('neutral', icon('shield'), 'No password needed'),
        chip('neutral', icon('eye'), 'Acts only on Floatline offers'),
        chip('neutral', icon('bolt'), 'Chrome · Edge · Brave'),
      ),
    ),
  );
}

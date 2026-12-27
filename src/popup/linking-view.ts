/** Not linked yet: the way to Floatline, which hands the code over by itself, and the code typed by hand. */
import type { PopupState } from '../messages.ts';
import { SITE_PATHS, siteUrl } from '../site-paths.ts';
import { codeForm } from '../ui/code-form.ts';
import type { Icon } from '../ui/components.ts';
import { h } from '../ui/dom.ts';
import { iconTile, lockLine, soon } from './parts.ts';
import type { PopupActions, PopupExtras } from './types.ts';

function does(name: Icon, words: string, side: HTMLElement | null = null): HTMLElement {
  return h('li', { class: 'popup-does' }, iconTile(name, 15), h('span', {}, words), side);
}

export function linkingView(
  state: Extract<PopupState, { paired: false }>,
  actions: PopupActions,
  extras: PopupExtras,
): HTMLElement {
  return h(
    'div',
    { class: 'popup-body' },
    h(
      'div',
      { class: 'popup-scroll popup-linking' },
      h(
        'section',
        { class: 'popup-link-card' },
        h('span', { class: 'popup-link-mark', attrs: { 'aria-hidden': 'true' } }),
        h('h1', { class: 'popup-link-title' }, 'Link your Floatline account'),
        h(
          'p',
          { class: 'popup-link-text' },
          'You need it to sell on Floatline Market. Link once, and it sends and follows the Steam offers for your sales.',
        ),
      ),
      h(
        'a',
        {
          class: 'ext-button popup-link-go',
          attrs: {
            href: siteUrl(state.siteOrigin, SITE_PATHS.accountPairing),
            target: '_blank',
            rel: 'noreferrer',
          },
        },
        'Connect on Floatline',
      ),
      state.disconnectUnconfirmed
        ? h(
            'p',
            {
              class: 'popup-strip',
              attrs: { 'data-tone': 'coral', 'data-testid': 'disconnect-unconfirmed' },
            },
            'Floatline could not be told that you unlinked. Disconnect it in Account › Trading setup too.',
          )
        : null,
      h(
        'ul',
        { class: 'popup-does-list' },
        does('plane', 'Sends the offer when your skin sells'),
        does('shield', 'Checks every offer you get against your order', soon()),
        does('sell', 'Keeps your Market listings live'),
      ),
      codeForm(state.siteOrigin, actions, extras.pairProblem ?? null, extras.prompt ?? null),
      extras.development ?? null,
    ),
    lockLine('No Steam password or API key needed'),
  );
}

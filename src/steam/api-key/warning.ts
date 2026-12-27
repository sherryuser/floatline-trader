/**
 * On Steam's API key page: a warning, for scam sites have people make a key and then cancel their real trade offers with
 * it. It reads whether there is a key to revoke, never the key, and keeps nothing: put away, it is back the next time the page
 * is opened. "Revoke my key" presses Steam's own button, on the user's own press alone.
 */
import { ask } from '../../ask.ts';
import { chip, dot, logo } from '../../ui/components.ts';
import { h } from '../../ui/dom.ts';
import { createShadowHost } from '../shadow.ts';
import { findRevoke } from './page.ts';
import css from './warning.css?inline';

const HOST_ID = 'floatline-api-key-warning';

const WHY =
  'Scam sites ask you to make a key so they can cancel real trade offers and send you fake ones. If a website told you to paste a key, close this page.';

/** `none`: nothing is there to revoke. `gone`: Steam's button was there, and is not any more. */
type Revoking = 'none' | 'offered' | 'gone';

const WORDS: Readonly<Record<Revoking, string>> = {
  none: WHY,
  offered: `${WHY} A key you don’t remember making? Revoke it now.`,
  gone: 'Steam’s page has changed since you opened it. Nothing was revoked. Reload the page and try again.',
};

function button(
  kind: 'coral' | 'outline',
  label: string,
  testId: string,
  press: (event: Event) => void,
): HTMLElement {
  const attrs = { type: 'button', 'data-kind': kind, 'data-testid': testId };
  return h('button', { class: 'ext-button', attrs, on: { click: press } }, label);
}

export function renderKeyWarning(
  revoking: Revoking,
  actions: { readonly revoke: (event: Event) => void; readonly putAway: () => void },
): HTMLElement {
  const title = 'Floatline never needs your Steam API key';
  const offered = revoking === 'offered';
  return h(
    'section',
    { class: 'warning', attrs: { 'aria-label': title } },
    h(
      'div',
      { class: 'warning-top' },
      logo(20),
      h('h2', { class: 'warning-title' }, title),
      chip('coral', dot(), 'Scam warning'),
    ),
    h(
      'div',
      { class: 'warning-main' },
      h('p', { class: 'warning-words', attrs: { role: 'status' } }, WORDS[revoking]),
      offered ? button('coral', 'Revoke my key', 'revoke-key', actions.revoke) : null,
      offered ? button('outline', 'I made it myself', 'own-key', actions.putAway) : null,
    ),
  );
}

/** The mark on the toolbar's button, for this tab alone. An extension that does not answer leaves the warning as it is. */
function mark(warns: boolean): void {
  void ask({ kind: 'key_page', warns }).catch(() => undefined);
}

export function startKeyWarning(document: Document): void {
  const { host, root } = createShadowHost(document, HOST_ID, css);
  const draw = (revoking: Revoking) => {
    root.querySelector('.warning')?.remove();
    root.append(renderKeyWarning(revoking, { revoke, putAway }));
  };
  const revoke = (event: Event) => {
    // A script of the page cannot press it.
    if (!event.isTrusted) return;
    // Found anew: Steam may have drawn its page again since.
    const steams = findRevoke(document);
    if (steams === null) draw('gone');
    else steams.click();
  };
  const putAway = () => {
    host.remove();
    mark(false);
  };
  draw(findRevoke(document) === null ? 'none' : 'offered');
  (document.getElementById('mainContents') ?? document.body).prepend(host);
  mark(true);
}

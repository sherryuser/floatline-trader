/** The code typed by hand, in the popup and on the welcome page: folded away, for the site hands a code over by itself. */
import { agreementNote } from '../agreement.ts';
import { replacePrompt, typedInto } from './components.ts';
import { h } from './dom.ts';

export interface CodeFormActions {
  readonly pair: (code: string) => void;
  /** The seller agreed to replace the current connection with the code they typed. */
  readonly replace: () => void;
  readonly keep: () => void;
}

export function codeForm(
  siteOrigin: string,
  actions: CodeFormActions,
  problem: string | null,
  prompt: { readonly connectedTo: string | null } | null,
): HTMLElement {
  const input = h('input', {
    class: 'code-field',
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
  const opened = problem !== null || prompt !== null;
  return h(
    'details',
    { class: 'code-by-hand', attrs: opened ? { open: '' } : {} },
    h('summary', {}, 'Type a code instead'),
    // Over the press that links, whichever way the code came.
    agreementNote(siteOrigin, 'code-agreement'),
    h(
      'form',
      {
        class: 'code-form',
        on: {
          submit: (event) => {
            event.preventDefault();
            actions.pair(typedInto(event));
          },
        },
      },
      input,
      h('button', { class: 'ext-button', attrs: { type: 'submit' } }, 'Link'),
    ),
    problem === null ? null : h('p', { class: 'code-problem', attrs: { role: 'alert' } }, problem),
    prompt === null ? null : replacePrompt(prompt.connectedTo, actions.replace, actions.keep),
  );
}

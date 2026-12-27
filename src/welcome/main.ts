/** The welcome page: draws the setup from the background worker's state, and keeps it current. */
import { ask } from '../ask.ts';
import { CHANGED_KEYS } from '../messages.ts';
import { readTypedCode } from '../sale/pairing-code.ts';
import { createStage } from '../ui/redraw.ts';
import { renderWelcome } from './view.ts';
import type { WelcomeActions } from './view.ts';

const mount = document.getElementById('welcome');
const stage = mount === null ? null : createStage(mount);
let problem: string | null = null;
let pendingCode: string | null = null;
let prompt: { readonly connectedTo: string | null } | null = null;

async function load(): Promise<void> {
  const state = await ask({ kind: 'popup' });
  stage?.draw(() => renderWelcome(state, actions, problem, prompt));
}

async function exchange(code: string, replace: boolean): Promise<void> {
  const outcome = await ask({ kind: 'pair', code, replace });
  if (!outcome.paired && outcome.reason === 'already_connected') {
    pendingCode = code;
    prompt = { connectedTo: outcome.connectedTo ?? null };
    problem = null;
  } else {
    pendingCode = null;
    prompt = null;
    problem = outcome.paired ? null : outcome.problem.message;
  }
  await load();
}

const actions: WelcomeActions = {
  pair: (typed) => {
    const typedCode = readTypedCode(typed);
    if (!typedCode.ok) {
      problem = typedCode.message;
      void load();
      return;
    }
    // One attempt per press: a refused code is never sent again by itself.
    void exchange(typedCode.code, false);
  },
  replace: () => {
    if (pendingCode !== null) void exchange(pendingCode, true);
  },
  keep: () => {
    pendingCode = null;
    prompt = null;
    void load();
  },
  finish: () => {
    window.close();
  },
};

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && CHANGED_KEYS.connection in changes) void load();
});

void load();

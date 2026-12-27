/** The toolbar popup: asks the background worker for its state and draws it. */
import { ask } from '../ask.ts';
import { readTypedCode } from '../sale/pairing-code.ts';
import { CHANGED_KEYS } from '../messages.ts';
import type { CancelOutcome, PopupState, Request, Responses, SendOutcome } from '../messages.ts';
import { troubleOf } from '../sale/trouble.ts';
import { SITE_PATHS, siteUrl } from '../site-paths.ts';
import { tickCountdowns } from '../ui/components.ts';
import { createStage } from '../ui/redraw.ts';
import { renderPopup, STEAM_SENT_OFFERS_URL } from './view.ts';
import type { Notice, PopupActions, ReplaceQuestion, View } from './view.ts';

/**
 * What a build may add to the popup's settings, drawn anew through `redraw`. One does: Floatline's own development build, the
 * switch of its recorder (`Addition` in `background/worker.ts`).
 */
export type PopupAddition = (redraw: () => void) => {
  readonly element: (state: PopupState | null) => HTMLElement | null;
};

/** What changes while the popup is open: kept for good, and what the worker finds, kept in the session's storage. */
const KEPT = [CHANGED_KEYS.connection, CHANGED_KEYS.pause];
const FOUND = [CHANGED_KEYS.follow, CHANGED_KEYS.steam, CHANGED_KEYS.renewal];

const mount = document.getElementById('popup');
const stage = mount === null ? null : createStage(mount);
let state: PopupState | null = null;
/** When the worker answered with it. */
let checkedAt = new Date();
let view: View = 'overview';
let pairProblem: string | null = null;
/** A typed code waiting for the seller's word before it replaces the current connection. */
let pendingCode: string | null = null;
let prompt: ReplaceQuestion | null = null;
/** What the last action came to, shown above the sales. */
let notice: Notice | null = null;
/** Where the sale stood that the notice says is not done; null when it says that something is. */
let stoppedAt: { readonly orderId: string; readonly state: string } | null = null;
/** Sales whose Send or Cancel is under way. */
const busy = new Set<string>();
/** The sale that had just sold as the popup opened. */
let news: string | null = null;
/** Whether it is shown by itself, which it is only while nothing goes wrong with it; not once the seller has gone anywhere. */
let byItself = false;
let development: ReturnType<PopupAddition> | null = null;

function draw(): void {
  if (state === null) return;
  const now = state;
  stage?.draw(() =>
    renderPopup(now, view, actions, new Date(), {
      ...{ pairProblem, notice, prompt, busy, checkedAt },
      development: development?.element(now) ?? null,
    }),
  );
}

/** Whether the extension goes on with this sale by itself: nothing stands in its way, nor in that of them all. */
function goesOn(next: PopupState, orderId: string): boolean {
  if (!next.paired || next.popup === null) return false;
  const { seller, steam, sales } = next.popup;
  return (
    troubleOf(next.steam, { readiness: seller.readiness, steam }) === null &&
    sales.some((sale) => sale.orderId === orderId) &&
    (next.follow[orderId]?.problem ?? null) === null &&
    !next.tried.includes(orderId)
  );
}

function stateOf(next: PopupState | null, orderId: string): string | null {
  if (next?.paired !== true || next.popup === null) return null;
  return next.popup.sales.find((sale) => sale.orderId === orderId)?.state.state ?? null;
}

/** Asked for more than once at a time, the last answer asked for is the one shown. */
let asked = 0;
let shown = 0;

async function load(): Promise<void> {
  asked += 1;
  const mine = asked;
  const next = await ask({ kind: 'popup' });
  if (mine < shown) return;
  shown = mine;
  state = next;
  checkedAt = new Date();
  // Done after all: the sale's own steps say so, and not what stopped it before.
  const isKnown = !next.paired || next.popup !== null;
  if (stoppedAt !== null && isKnown && stateOf(next, stoppedAt.orderId) !== stoppedAt.state) {
    notice = null;
    stoppedAt = null;
  }
  // The worker could not send the offer while its sale was open: the overview says why, and what to do.
  if (byItself && news !== null && !goesOn(next, news)) {
    byItself = false;
    view = 'overview';
  }
  const sold = next.paired ? (next.alert?.orderId ?? null) : null;
  if (sold !== null && news === null && view === 'overview' && goesOn(next, sold)) {
    news = sold;
    byItself = true;
    view = { sale: sold };
    // Shown by itself once: the next opening is the overview.
    await ask({ kind: 'alert_seen', orderId: sold });
  }
  draw();
}

async function exchange(code: string, replace: boolean): Promise<void> {
  const outcome = await ask({ kind: 'pair', code, replace });
  if (!outcome.paired && outcome.reason === 'already_connected') {
    pendingCode = code;
    prompt = { connectedTo: outcome.connectedTo ?? null };
    pairProblem = null;
  } else {
    pendingCode = null;
    prompt = null;
    pairProblem = outcome.paired ? null : outcome.problem.message;
  }
  await load();
}

const isDone = ({ state: came }: SendOutcome | CancelOutcome) =>
  came !== 'not_sent' && came !== 'not_cancelled';

function sentNotice(orderId: string, outcome: SendOutcome): Notice {
  if (outcome.state === 'not_sent') {
    return {
      // Pressed while the worker was sending it by itself: nothing is wrong.
      tone: outcome.reason === 'busy' ? 'done' : 'problem',
      message: outcome.problem.message,
      fallback: outcome.fallback === null ? null : { orderId, to: outcome.fallback },
    };
  }
  const confirm =
    outcome.confirmation === 'mobile'
      ? ' Confirm it in the Steam Mobile app.'
      : outcome.confirmation === 'email'
        ? ' Confirm it from the email Steam sent you.'
        : '';
  const reported =
    outcome.report.state === 'refused'
      ? ` Floatline did not take the report: ${outcome.report.problem.message}`
      : outcome.report.state === 'queued'
        ? ' Floatline will be told once it can be reached.'
        : '';
  return {
    tone: outcome.report.state === 'refused' ? 'problem' : 'done',
    message: `${outcome.already ? 'Your open offer for this sale was found and reported.' : 'Offer sent.'}${confirm}${reported}`,
    fallback: null,
  };
}

function cancelNotice(outcome: CancelOutcome): Notice {
  switch (outcome.state) {
    case 'cancelled':
      return {
        tone: 'done',
        message: 'Steam canceled the offer, and Floatline has been told.',
        fallback: null,
      };
    case 'cleared':
      return {
        tone: 'done',
        message: 'The offer left open is canceled at Steam.',
        fallback: null,
      };
    case 'over':
      return {
        tone: 'done',
        message: 'The offer had ended already. Floatline sees it.',
        fallback: null,
      };
    case 'not_cancelled':
      return { tone: 'problem', message: outcome.problem.message, fallback: null };
  }
}

const NO_ANSWER: Notice = {
  tone: 'problem',
  message: 'The extension did not finish. See below where this sale stands.',
  fallback: null,
};

/** One press, one request: the button stays off until the worker answers, or the browser has stopped it. */
async function pressed<R extends Extract<Request, { kind: 'send_offer' | 'cancel_offer' }>>(
  request: R,
  say: (outcome: Responses[R['kind']]) => Notice,
): Promise<void> {
  const { orderId } = request;
  if (busy.has(orderId)) return;
  busy.add(orderId);
  notice = null;
  draw();
  const at = stateOf(state, orderId);
  const { said, done } = await ask(request).then(
    (outcome) => ({ said: say(outcome), done: isDone(outcome) }),
    () => ({ said: NO_ANSWER, done: false }),
  );
  busy.delete(orderId);
  notice = said;
  stoppedAt = done || at === null ? null : { orderId, state: at };
  await load();
}

/** Steam's own page for the sale's offer; or, when it may not be opened now, why. */
function openOnSteam(
  request: Extract<Request, { kind: 'open_sale' } | { kind: 'none_there' }>,
): void {
  void ask(request).then(async ({ opened, problem, fallback }) => {
    if (opened) {
      window.close();
      return;
    }
    notice = {
      tone: 'problem',
      message: problem?.message ?? 'This sale is no longer waiting for your offer.',
      fallback: fallback === null ? null : { orderId: request.orderId, to: fallback },
    };
    stoppedAt = null;
    await load();
  });
}

function openOnSite(path: (typeof SITE_PATHS)[keyof typeof SITE_PATHS]): void {
  if (state !== null) void chrome.tabs.create({ url: siteUrl(state.siteOrigin, path) });
}

const actions: PopupActions = {
  sendSale: (orderId) => {
    void pressed({ kind: 'send_offer', orderId }, (outcome) => {
      // Sent, its steps tick off here; not sent, the overview says what stands in the way.
      if (outcome.state === 'not_sent' && outcome.reason !== 'busy') view = 'overview';
      return sentNotice(orderId, outcome);
    });
  },
  openSale: (orderId) => {
    openOnSteam({ kind: 'open_sale', orderId });
  },
  noneThere: (orderId) => {
    openOnSteam({ kind: 'none_there', orderId });
  },
  cancelSale: (orderId) => {
    void pressed({ kind: 'cancel_offer', orderId }, cancelNotice);
  },
  openSite: () => {
    openOnSite(SITE_PATHS.home);
  },
  openHistory: () => {
    openOnSite(SITE_PATHS.transactions);
  },
  openTradingSetup: () => {
    openOnSite(SITE_PATHS.accountPairing);
  },
  openSentOffers: () => {
    void chrome.tabs.create({ url: STEAM_SENT_OFFERS_URL });
  },
  showView: (next) => {
    view = next;
    byItself = false;
    notice = null;
    draw();
  },
  refresh: () => {
    void load();
  },
  pair: (typed) => {
    const typedCode = readTypedCode(typed);
    if (!typedCode.ok) {
      pairProblem = typedCode.message;
      draw();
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
    draw();
  },
  disconnect: () => {
    void ask({ kind: 'disconnect' }).then(async () => {
      view = 'overview';
      await load();
    });
  },
  pause: (on) => {
    void ask({ kind: 'pause', on }).then(load);
  },
  saveSettings: (settings) => {
    void ask({ kind: 'settings', settings });
    if (state !== null) state = { ...state, settings };
  },
  openSteam: () => {
    void ask({ kind: 'open_steam' }).then(() => {
      window.close();
    });
  },
};

/** Runs once, as the browser opens the popup. */
export function startPopup(add: PopupAddition | null): void {
  development = add?.(draw) ?? null;

  setInterval(() => {
    if (mount !== null && stage?.isPressed() === false) tickCountdowns(mount, new Date());
  }, 1000);

  chrome.storage.onChanged.addListener((changes, area) => {
    // Linked from the site while the popup is open; a pause that ended; or the worker sent an offer, saw a step on Steam, or
    // lost Steam.
    const keys = area === 'local' ? KEPT : area === 'session' ? FOUND : [];
    if (keys.some((key) => key in changes)) void load();
  });

  void load().then(async () => {
    // What Steam shows now, drawn once the follow is done.
    if (state?.paired !== true) return;
    await ask({ kind: 'follow' });
    await load();
  });
}

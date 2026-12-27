/** The toolbar popup: asks the background worker for its state and draws it. */
import { ask } from '../ask.ts';
import { readTypedCode } from '../sale/pairing-code.ts';
import type { SellerSale } from '../contract.ts';
import type { CancelOutcome, PopupState, Request, SendOutcome } from '../messages.ts';
import { SITE_PATHS, siteUrl } from '../site-paths.ts';
import { tickCountdowns } from '../ui/components.ts';
import { renderPopup, STEAM_SENT_OFFERS_URL } from './view.ts';
import type { Notice, PopupActions, ReplaceQuestion, View } from './view.ts';

/**
 * What a build may add to the popup's settings, drawn anew through `redraw`. One does: Floatline's own development build, the
 * switch of its recorder (`Addition` in `background/worker.ts`).
 */
export type PopupAddition = (redraw: () => void) => {
  readonly element: (state: PopupState | null) => HTMLElement | null;
};

const mount = document.getElementById('popup');
let state: PopupState | null = null;
let view: View = 'overview';
let pairProblem: string | null = null;
/** A typed code waiting for the seller's word before it replaces the current connection. */
let pendingCode: string | null = null;
let prompt: ReplaceQuestion | null = null;
/** What the last action came to, shown above the sales. */
let notice: Notice | null = null;
/** Sales whose Send or Cancel is under way. */
const busy = new Set<string>();
/** The sale the alert shows, kept while the popup stays open. */
let alertSale: SellerSale | null = null;
/** The welcome page shows the popup as a picture: it must not use up the sale alert. */
const preview = new URLSearchParams(location.search).has('preview');

let development: ReturnType<PopupAddition> | null = null;

function draw(): void {
  if (mount === null || state === null) return;
  const shown: PopupState =
    state.paired && view === 'alert' ? { ...state, alert: alertSale } : state;
  mount.replaceChildren(
    renderPopup(shown, view, actions, new Date(), {
      pairProblem,
      notice,
      prompt,
      busy,
      development: development?.element(state) ?? null,
    }),
  );
}

/** Whether the sale the alert shows still waits for its offer, with nothing tried yet. */
function isNews(next: PopupState, sale: SellerSale | null): boolean {
  if (!next.paired || next.popup === null || sale === null) return false;
  const { orderId } = sale;
  const now = next.popup.sales.find((one) => one.orderId === orderId);
  return (
    now?.state.state === 'to_send' &&
    (next.follow[orderId]?.problem ?? null) === null &&
    !next.tried.includes(orderId)
  );
}

async function load(): Promise<void> {
  const next = await ask({ kind: 'popup' });
  state = next;
  // The worker sent the offer while the alert was open, or could not: the overview says which.
  if (view === 'alert' && !isNews(next, alertSale)) view = 'overview';
  if (!preview && next.paired && next.alert !== null && alertSale === null && view === 'overview') {
    alertSale = next.alert;
    view = 'alert';
    // The alert shows once: the next opening is the overview.
    await ask({ kind: 'alert_seen', orderId: next.alert.orderId });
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
    await load();
  });
}

const actions: PopupActions = {
  sendSale: (orderId) => {
    // One press, one send: the button stays off until the worker answers.
    if (busy.has(orderId)) return;
    busy.add(orderId);
    notice = null;
    view = 'overview';
    draw();
    void ask({ kind: 'send_offer', orderId }).then(async (outcome) => {
      busy.delete(orderId);
      notice = sentNotice(orderId, outcome);
      await load();
    });
  },
  openSale: (orderId) => {
    openOnSteam({ kind: 'open_sale', orderId });
  },
  noneThere: (orderId) => {
    openOnSteam({ kind: 'none_there', orderId });
  },
  cancelSale: (orderId) => {
    if (busy.has(orderId)) return;
    busy.add(orderId);
    notice = null;
    draw();
    void ask({ kind: 'cancel_offer', orderId }).then(async (outcome) => {
      busy.delete(orderId);
      notice = cancelNotice(outcome);
      await load();
    });
  },
  openSite: () => {
    if (state !== null)
      void chrome.tabs.create({ url: siteUrl(state.siteOrigin, SITE_PATHS.home) });
  },
  openSentOffers: () => {
    void chrome.tabs.create({ url: STEAM_SENT_OFFERS_URL });
  },
  showView: (next) => {
    view = next;
    draw();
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
    if (mount !== null) tickCountdowns(mount, new Date());
  }, 1000);

  chrome.storage.onChanged.addListener((changes, area) => {
    // Paired from the site while the popup is open.
    if (area === 'local' && 'connectionChangedAt' in changes) void load();
  });

  void load().then(async () => {
    // What Steam shows now, drawn once the follow is done; the preview asks Steam nothing.
    if (preview || state?.paired !== true) return;
    await ask({ kind: 'follow' });
    await load();
  });
}

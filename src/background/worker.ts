/**
 * The background worker: the browser's side of `service.ts`. It answers the extension's pages and
 * scripts, takes a pairing code or a sale to send from the Floatline site, looks at the seller's
 * sales twice a minute, and at once when the site says that one changed, for the badge, the notifications
 * and an offer to send, and follows them on Steam about every three minutes and as an offer changes.
 */
import { createHttpApi } from '../api/client.ts';
import { requestSchema } from '../messages.ts';
import { BUILD } from '../build-settings.ts';
import { createService } from './service.ts';
import { indexedDbTokenStore } from './token-store.ts';
import {
  answerToSite,
  byHandOrderFromSite,
  isLookFromSite,
  pairingCodeFromSite,
  sendAnswerToSite,
  sendOrderFromSite,
} from './site-pairing.ts';
import { cancelRule, REFERER_RULE_IDS, refererFor, sendRule } from './steam/referer-rule.ts';
import type { RefererRule } from './steam/referer-rule.ts';
import { readSignInCookies } from './steam/answers.ts';
import type { SteamCookieName } from './steam/answers.ts';
import { createSteamRequests } from './steam/web.ts';
import type { BadgeTone, Platform, Sender } from './service.ts';
import type { SteamAccess, SteamWatch } from './trading.ts';

/** False at build time in every build without a recorder (`Addition`), whose minifier then drops what leads to one. */
declare const FLOATLINE_RECORDER: boolean;

/**
 * What a build may add to the worker. One does: Floatline's own development build has a recorder of what Steam answers it,
 * to test against. It is not in this repository, and a store build that holds any of it is refused (`scripts/build.ts`).
 */
export type Addition = (to: {
  readonly storage: Platform;
  readonly steam: SteamAccess;
}) => SteamWatch & {
  /** What answers a message of the extension's own popup, once the worker is ready; null when it is not one for the addition. */
  readonly answer: (message: unknown) => (() => Promise<unknown>) | null;
};

const POLL_ALARM = 'floatline-poll';
const FOLLOW_ALARM = 'floatline-follow';

/*
 * The token is not in `chrome.storage` (it is in the extension's own IndexedDB, `token-store.ts`).
 * What is there (settings, the last seen sale states) is still kept from content scripts: set at
 * every start of the worker, and awaited before the worker handles anything.
 */
const storageLocked: Promise<void> = Promise.all([
  chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
  chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
]).then(
  () => undefined,
  (error: unknown) => {
    // Nothing secret is in that storage, so the worker goes on; the failure is not hidden.
    console.error('Floatline extension: storage access level not set', error);
  },
);

function headerRule(rule: RefererRule): chrome.declarativeNetRequest.Rule {
  return {
    id: rule.id,
    priority: rule.priority,
    action: {
      type: rule.action.type,
      requestHeaders: rule.action.requestHeaders.map((header) => ({ ...header })),
    },
    condition: {
      regexFilter: rule.condition.regexFilter,
      requestMethods: [...rule.condition.requestMethods],
      resourceTypes: [...rule.condition.resourceTypes],
      initiatorDomains: [...rule.condition.initiatorDomains],
      tabIds: [...rule.condition.tabIds],
    },
  };
}

/**
 * Changes the header rules (`steam/referer-rule.ts`), and says whether the browser took the change.
 * A failure is said without the rule, which may name a buyer's trade link.
 */
async function changeRules(
  remove: readonly number[],
  add: readonly RefererRule[],
): Promise<boolean> {
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [...remove],
      addRules: add.map(headerRule),
    });
    return true;
  } catch {
    console.error('Floatline extension: Steam header rules not changed');
    return false;
  }
}

/** The cancel's rule, made again at every start; a send's rule left by a stopped worker goes. */
const refererSet: Promise<boolean> = changeRules(Object.values(REFERER_RULE_IDS), [
  cancelRule(BUILD.steamCommunityOrigin, chrome.runtime.id),
]);

const withReferer = refererFor({
  set: (referer) =>
    changeRules(
      [REFERER_RULE_IDS.send],
      [sendRule(BUILD.steamCommunityOrigin, chrome.runtime.id, referer)],
    ),
  clear: () => changeRules([REFERER_RULE_IDS.send], []),
});

const ready: Promise<void> = Promise.all([storageLocked, refererSet]).then(() => undefined);

interface UserAgentData {
  readonly brands: readonly { readonly brand: string }[];
  readonly platform: string;
}

function userAgentData(): UserAgentData | null {
  const data: unknown = Reflect.get(navigator, 'userAgentData');
  if (typeof data !== 'object' || data === null) return null;
  const brands: unknown = Reflect.get(data, 'brands');
  const platform: unknown = Reflect.get(data, 'platform');
  if (!Array.isArray(brands) || typeof platform !== 'string') return null;
  return {
    brands: brands.flatMap((entry: unknown) => {
      const brand: unknown =
        typeof entry === 'object' && entry !== null ? Reflect.get(entry, 'brand') : null;
      return typeof brand === 'string' ? [{ brand }] : [];
    }),
    platform,
  };
}

function browserName(): string {
  const data = userAgentData();
  const names = data?.brands.map((entry) => entry.brand) ?? [];
  const browser = names.includes('Microsoft Edge')
    ? 'Edge'
    : names.includes('Brave')
      ? 'Brave'
      : names.includes('Google Chrome')
        ? 'Chrome'
        : 'Chromium';
  const platform = data?.platform === undefined || data.platform === '' ? null : data.platform;
  return platform === null ? browser : `${browser} on ${platform}`;
}

/** The toolbar's badge as drawn: its two colors, and the text on both. The browser takes no variable here. */
const BADGE = { gold: '#ffcf6b', coral: '#ff6a4a', gray: '#857a6e', text: '#1a0b06' } as const;

/** The toolbar's button: the mark, and the same in gray while the seller has paused the sending. */
const toolbarIcon = (tone: BadgeTone) => {
  const name = tone === 'gray' ? 'icon-paused' : 'icon';
  return { '16': `/icons/${name}-16.png`, '32': `/icons/${name}-32.png` };
};

/**
 * The tabs whose badge has a color of its own. The browser can change that, and not take it away: so a tab where the key page's
 * warning was put away gets each color that the others get.
 */
const COLORED_TABS = 'coloredTabs';

async function coloredTabs(): Promise<readonly number[]> {
  const kept: unknown = (await chrome.storage.session.get(COLORED_TABS))[COLORED_TABS];
  return Array.isArray(kept) ? kept.filter((id): id is number => typeof id === 'number') : [];
}

const tokens = indexedDbTokenStore();

const platform: Platform = {
  readToken: () => tokens.read(),
  writeToken: (token) => tokens.write(token),
  removeToken: () => tokens.remove(),
  readLocal: async (key) => (await chrome.storage.local.get(key))[key],
  writeLocal: (key, value) => chrome.storage.local.set({ [key]: value }),
  removeLocal: (key) => chrome.storage.local.remove(key),
  readSession: async (key) => (await chrome.storage.session.get(key))[key],
  writeSession: (key, value) => chrome.storage.session.set({ [key]: value }),
  openTab: async (url) => (await chrome.tabs.create({ url })).id ?? null,
  openTabBehind: async (url) => {
    // Refused while the browser runs with no window open: the next minute tries again.
    const tab = await chrome.tabs.create({ url, active: false }).catch(() => null);
    return tab?.id ?? null;
  },
  closeTabBehind: async (tabId) => {
    // Refused once the seller has closed it.
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.active === false) await chrome.tabs.remove(tabId).catch(() => undefined);
  },
  notify: async ({ id, title, message, button }) => {
    await chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title,
      message,
      ...(button === null ? {} : { buttons: [{ title: button }] }),
    });
  },
  setBadge: async (text, title, tone) => {
    const color = BADGE[tone];
    await chrome.action.setBadgeBackgroundColor({ color });
    for (const tabId of await coloredTabs()) {
      // Refused once the tab is closed.
      await chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => undefined);
    }
    await chrome.action.setBadgeTextColor({ color: BADGE.text });
    await chrome.action.setBadgeText({ text });
    await chrome.action.setIcon({ path: toolbarIcon(tone) });
    await chrome.action.setTitle({ title });
  },
  setTabBadge: async (tabId, title) => {
    const color = title === null ? await chrome.action.getBadgeBackgroundColor({}) : BADGE.coral;
    // Refused once the tab is closed.
    await Promise.allSettled([
      chrome.action.setBadgeBackgroundColor({ tabId, color }),
      // With no text the tab shows what the others do, and with no title the extension's name.
      chrome.action.setBadgeText(title === null ? { tabId } : { tabId, text: '!' }),
      chrome.action.setTitle({ tabId, title: title ?? '' }),
    ]);
    const others = (await coloredTabs()).filter((id) => id !== tabId);
    const colored = title === null ? [...others, tabId] : others;
    await chrome.storage.session.set({ [COLORED_TABS]: colored });
  },
  browserName,
};

const steam: SteamAccess = {
  requests: (seen) =>
    createSteamRequests(
      { community: BUILD.steamCommunityOrigin, api: BUILD.steamApiOrigin },
      { fetch: (input, init) => fetch(input, init), withReferer, seen },
    ),
  cookies: async () => {
    const cookie = async (name: SteamCookieName) =>
      (await chrome.cookies.get({ url: `${BUILD.steamCommunityOrigin}/`, name }))?.value ?? null;
    return readSignInCookies(await cookie('steamLoginSecure'), await cookie('sessionid'));
  },
};

function senderOf(sender: chrome.runtime.MessageSender): Sender | null {
  if (sender.id !== chrome.runtime.id) return null;
  const url = sender.url ?? '';
  if (url.startsWith(`chrome-extension://${chrome.runtime.id}/`)) return { from: 'extension_page' };
  if (url.startsWith('https://steamcommunity.com/')) {
    return { from: 'steam_page', tabId: sender.tab?.id ?? null, url };
  }
  return null;
}

function createAlarms(): void {
  // Half a minute is the least the browser takes, from Chrome 120 on; one before makes a minute of it.
  void chrome.alarms.create(POLL_ALARM, { periodInMinutes: 0.5 });
  void chrome.alarms.create(FOLLOW_ALARM, { periodInMinutes: 3 });
}

/** Runs once, as the browser starts the worker: every listener is there before it is first asked. */
export function startWorker(add: Addition | null): void {
  const added = FLOATLINE_RECORDER && add !== null ? add({ storage: platform, steam }) : null;
  const service = createService(
    createHttpApi(BUILD.apiOrigin, fetch, chrome.runtime.getManifest().version),
    platform,
    BUILD.siteOrigins[0] ?? '',
    {
      steam,
      steamOrigin: BUILD.steamCommunityOrigin,
      steamLoginOrigin: BUILD.steamLoginOrigin,
      watch: added,
    },
  );

  chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    const from = senderOf(sender);
    const answering = from?.from === 'extension_page' ? (added?.answer(message) ?? null) : null;
    if (answering !== null) {
      ready.then(answering).then(respond, (error: unknown) => {
        console.error('Floatline extension:', error);
        respond(undefined);
      });
      return true;
    }
    const request = requestSchema.safeParse(message);
    if (!request.success || from === null) return false;
    const data = request.data;
    ready
      .then(() => service.handle(data, from))
      .then(respond, (error: unknown) => {
        console.error('Floatline extension:', error);
        respond(undefined);
      });
    return true;
  });

  /**
   * The Floatline site (`externally_connectable`) sends one of four messages (`site-pairing.ts`): that a
   * sale changed, that a sale's offer be sent, whether it may be made by hand, and a pairing code.
   */
  chrome.runtime.onMessageExternal.addListener((message: unknown, sender, respond) => {
    if (isLookFromSite(message, sender.origin, BUILD.siteOrigins)) {
      void ready.then(() => service.look());
      return false;
    }
    const orderId = sendOrderFromSite(message, sender.origin, BUILD.siteOrigins);
    if (orderId !== null) {
      ready
        .then(() => service.handle({ kind: 'send_offer', orderId }, { from: 'site' }))
        .then(
          (outcome) => {
            respond(sendAnswerToSite(outcome));
          },
          (error: unknown) => {
            console.error('Floatline extension:', error);
            respond({ type: 'floatline/offer-failed', reason: 'failed' });
          },
        );
      return true;
    }
    const byHand = byHandOrderFromSite(message, sender.origin, BUILD.siteOrigins);
    if (byHand !== null) {
      ready
        .then(() => service.handle({ kind: 'by_hand_allowed', orderId: byHand }, { from: 'site' }))
        .then(
          ({ allowed }) => {
            respond({ type: 'floatline/by-hand-allowed', allowed });
          },
          (error: unknown) => {
            console.error('Floatline extension:', error);
            // Not known, which the site takes for a no.
            respond(null);
          },
        );
      return true;
    }
    const code = pairingCodeFromSite(message, sender.origin, BUILD.siteOrigins);
    if (code === null) return false;
    // Kept open (`return true`) until the exchange with the API has answered.
    // The site never replaces a connection: only the seller does, in the extension.
    ready
      .then(() =>
        service.handle({ kind: 'pair', code, replace: false }, { from: 'extension_page' }),
      )
      .then(
        (outcome) => {
          respond(answerToSite(outcome));
        },
        (error: unknown) => {
          console.error('Floatline extension:', error);
          respond({ type: 'floatline/pair-failed', reason: 'failed' });
        },
      );
    return true;
  });

  chrome.runtime.onInstalled.addListener((details) => {
    createAlarms();
    if (details.reason === 'install')
      void chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
  });

  chrome.runtime.onStartup.addListener(createAlarms);

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === POLL_ALARM) void ready.then(() => service.poll());
    if (alarm.name === FOLLOW_ALARM) void ready.then(() => service.follow());
  });

  /**
   * Steam renewed its sign-in cookie. The browser tells of the cookies of the extension's own hosts
   * alone, so no page but Steam's and Floatline's ever wakes the worker for this; and that it changed
   * is all that is taken from it.
   */
  chrome.cookies.onChanged.addListener(({ removed, cookie: { name } }) => {
    if (!removed && name === 'steamLoginSecure') void ready.then(() => service.steamSignedIn());
  });

  const noticePressed = (id: string) => {
    void chrome.notifications.clear(id);
    void ready.then(() => service.noticePressed(id));
  };
  chrome.notifications.onClicked.addListener(noticePressed);
  chrome.notifications.onButtonClicked.addListener(noticePressed);
}

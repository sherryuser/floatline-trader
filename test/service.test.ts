import { describe, expect, it } from 'vitest';
import { createHttpApi } from '../src/api/client.ts';
import {
  createStubWorld,
  stubFetch,
  STUB_ASSETS,
  STUB_BUYER_ACCOUNT_ID,
  STUB_ORDERS,
  STUB_PAIRING_CODE,
  STUB_SELLER_STEAM_ID,
  STUB_TRADE_URL,
} from '../src/api/stub.ts';
import type { StubWorld } from '../src/api/stub.ts';
import type { BrowserNotice } from '../src/background/notices.ts';
import { createService } from '../src/background/service.ts';
import type { Platform, Sender } from '../src/background/service.ts';
import { readSignInCookies } from '../src/background/steam/answers.ts';
import { createSteamRequests } from '../src/background/steam/web.ts';
import { DEVELOPMENT_EXTENSION_ID } from '../src/manifest.ts';

const NOW = new Date('2026-11-20T12:00:00Z');
const API = 'http://127.0.0.1:3200';
const SITE = 'https://floatline.test';
const extensionPage: Sender = { from: 'extension_page' };

function setup(options: { readonly reachable?: () => boolean } = {}) {
  const world = createStubWorld(NOW, DEVELOPMENT_EXTENSION_ID);
  const local = new Map<string, unknown>();
  const session = new Map<string, unknown>();
  const notifications: BrowserNotice[] = [];
  const tabBadges: (readonly [number, string | null])[] = [];
  const badges: string[] = [];
  const opened: string[] = [];
  const secrets = new Map<string, string>();
  const platform: Platform = {
    readToken: () => Promise.resolve(secrets.get('token')),
    writeToken: (value) => {
      secrets.set('token', value);
      return Promise.resolve();
    },
    removeToken: () => {
      secrets.delete('token');
      return Promise.resolve();
    },
    readLocal: (key) => Promise.resolve(local.get(key)),
    writeLocal: (key, value) => {
      // The token is never written to chrome.storage, under any key.
      if (key.toLowerCase().includes('token') || JSON.stringify(value ?? null).includes('flxe_')) {
        throw new Error(`the token was written to chrome.storage under ${key}`);
      }
      local.set(key, value);
      return Promise.resolve();
    },
    removeLocal: (key) => {
      local.delete(key);
      return Promise.resolve();
    },
    readSession: (key) => Promise.resolve(session.get(key)),
    writeSession: (key, value) => {
      session.set(key, value);
      return Promise.resolve();
    },
    openTab: (url) => {
      opened.push(url);
      return Promise.resolve(41);
    },
    openTabBehind: () => Promise.resolve(null),
    closeTabBehind: () => Promise.resolve(),
    notify: (notice) => {
      notifications.push(notice);
      return Promise.resolve();
    },
    setBadge: (text) => {
      badges.push(text);
      return Promise.resolve();
    },
    setTabBadge: (tabId, title) => {
      tabBadges.push([tabId, title]);
      return Promise.resolve();
    },
    browserName: () => 'Chrome on macOS',
  };
  const stub = stubFetch(world);
  const fetchImpl = (input: string, init: RequestInit) =>
    options.reachable === undefined || options.reachable()
      ? stub(input, init)
      : Promise.reject(new TypeError('Failed to fetch'));
  // Signed in to Steam as the seller, which a pairing needs; Steam itself answers nothing.
  const service = createService(createHttpApi(API, fetchImpl), platform, SITE, {
    steam: {
      requests: (seen) =>
        createSteamRequests(
          { community: 'https://steamcommunity.com', api: 'https://api.steampowered.com' },
          {
            fetch: () => Promise.reject(new TypeError('No Steam here')),
            withReferer: (_referer, send) => send(),
            seen,
          },
        ),
      cookies: () => Promise.resolve(readSignInCookies(`${STUB_SELLER_STEAM_ID}%7C%7C`, null)),
    },
  });
  return { world, local, session, secrets, notifications, badges, tabBadges, opened, service };
}

async function paired(options: { readonly reachable?: () => boolean } = {}) {
  const context = setup(options);
  const outcome = await context.service.handle(
    { kind: 'pair', code: STUB_PAIRING_CODE, replace: false },
    extensionPage,
  );
  expect(outcome).toEqual({ paired: true, tokenId: '7f0c2b1e-4d5a-4c3b-9a8e-1f2d3c4b5a69' });
  return context;
}

function steamPage(url: string, tabId: number | null = null): Sender {
  return { from: 'steam_page', tabId, url };
}

function reportBody(world: StubWorld) {
  expect(world.salesToSend.length + world.reports.length).toBeGreaterThan(0);
  return {
    tradeOfferId: '7300000009',
    partnerAccountId: STUB_BUYER_ACCOUNT_ID,
    assetIds: [STUB_ASSETS.sold],
    confirmation: 'mobile' as const,
  };
}

describe('pairing', () => {
  it('keeps the token the API gives for a code, and names the browser', async () => {
    const { local, secrets, world } = await paired();
    expect(local.has('token')).toBe(false);
    expect(secrets.get('token')).toMatch(/^flxe_[A-Za-z0-9_-]{43}$/);
    const pairRequest = world.requests.find((request) => request.path === '/api/v1/extension/pair');
    expect(JSON.parse(pairRequest?.body ?? '{}')).toEqual({
      code: STUB_PAIRING_CODE,
      browser: 'Chrome on macOS',
      steamId: STUB_SELLER_STEAM_ID,
    });
  });

  it('says plainly why a code was refused, and keeps no token', async () => {
    const { service, secrets } = setup();
    const outcome = await service.handle(
      { kind: 'pair', code: 'ABCDEFGH', replace: false },
      extensionPage,
    );
    expect(outcome).toEqual({
      paired: false,
      reason: 'pairing_code_not_valid',
      problem: {
        message:
          'That code is not valid. A code works once, for ten minutes. Get a new one on Floatline.',
        retry: false,
      },
    });
    expect(secrets.has('token')).toBe(false);
  });

  it('when Floatline took too long, says nothing changed and to try again, keeps no token, and the same code pairs after', async () => {
    const { service, secrets, world } = setup();
    world.pairingBusy = true;
    const busy = await service.handle(
      { kind: 'pair', code: STUB_PAIRING_CODE, replace: false },
      extensionPage,
    );
    expect(busy).toEqual({
      paired: false,
      reason: 'pairing_busy',
      problem: {
        message: 'Floatline took too long to answer. Nothing changed; try again.',
        retry: true,
      },
    });
    expect(secrets.has('token')).toBe(false);
    expect(world.pairingCodes.has(STUB_PAIRING_CODE)).toBe(true);

    world.pairingBusy = false;
    const again = await service.handle(
      { kind: 'pair', code: STUB_PAIRING_CODE, replace: false },
      extensionPage,
    );
    expect(again).toMatchObject({ paired: true });
  });

  it('after too many wrong codes, says when to try again and does not try by itself', async () => {
    const { service, world } = setup();
    world.wrongCodes = 10;
    const before = world.requests.length;
    const outcome = await service.handle(
      { kind: 'pair', code: 'ABCDEFGH', replace: false },
      extensionPage,
    );
    expect(outcome).toEqual({
      paired: false,
      reason: 'too_many_pairing_attempts',
      problem: { message: 'Too many attempts. Try again in 9 minutes.', retry: false },
    });
    expect(world.requests.length).toBe(before + 1);
  });
});

describe('disconnecting and pairing again', () => {
  it('ends its own token on Floatline’s side, then forgets it', async () => {
    const { service, world, secrets } = await paired();
    const held = secrets.get('token');
    expect(await service.handle({ kind: 'disconnect' }, extensionPage)).toEqual({
      confirmed: true,
    });
    expect(secrets.has('token')).toBe(false);
    expect(world.tokens.has(String(held))).toBe(false);
    const state = await service.handle({ kind: 'popup' }, extensionPage);
    expect(!state.paired && state.disconnectUnconfirmed).toBe(false);
  });

  it('when Floatline cannot be told, forgets the token and keeps saying it may still be live', async () => {
    let reachable = true;
    const { service, secrets } = await paired({ reachable: () => reachable });
    reachable = false;
    expect(await service.handle({ kind: 'disconnect' }, extensionPage)).toEqual({
      confirmed: false,
    });
    expect(secrets.has('token')).toBe(false);
    reachable = true;
    const state = await service.handle({ kind: 'popup' }, extensionPage);
    expect(!state.paired && state.disconnectUnconfirmed).toBe(true);
  });

  it('exchanges one code at a time: of two arriving together, the second is refused unasked', async () => {
    const { service, world, secrets } = setup();
    world.pairingCodes.add('Q9W8E7R6');
    const [first, second] = await Promise.all([
      service.handle({ kind: 'pair', code: STUB_PAIRING_CODE, replace: false }, extensionPage),
      service.handle({ kind: 'pair', code: 'Q9W8E7R6', replace: false }, extensionPage),
    ]);
    expect(first.paired).toBe(true);
    expect(second).toMatchObject({ paired: false, reason: 'failed' });
    expect(world.requests.filter((request) => request.path.endsWith('/pair'))).toHaveLength(1);
    expect(world.tokens.size).toBe(1);
    expect([...world.tokens]).toEqual([secrets.get('token')]);
    // The refused code was never spent.
    expect(world.pairingCodes.has('Q9W8E7R6')).toBe(true);
  });

  it('never replaces a connection without the seller’s word: a code from the site changes nothing', async () => {
    const { service, world, secrets } = await paired();
    const first = String(secrets.get('token'));
    world.pairingCodes.add('Q9W8E7R6');
    const before = world.requests.length;
    const outcome = await service.handle(
      { kind: 'pair', code: 'Q9W8E7R6', replace: false },
      extensionPage,
    );
    expect(outcome).toMatchObject({
      paired: false,
      reason: 'already_connected',
      connectedTo: 'Player One',
    });
    expect(secrets.get('token')).toBe(first);
    expect(world.requests.slice(before).some((request) => request.path.endsWith('/pair'))).toBe(
      false,
    );
    expect(world.pairingCodes.has('Q9W8E7R6')).toBe(true);
  });

  it('replaces the token only after a new code was exchanged, then ends the old one', async () => {
    const { service, world, secrets } = await paired();
    const first = String(secrets.get('token'));
    const refused = await service.handle(
      { kind: 'pair', code: 'ABCDEFGH', replace: true },
      extensionPage,
    );
    expect(refused.paired).toBe(false);
    expect(secrets.get('token')).toBe(first);
    world.pairingCodes.add('Q9W8E7R6');
    await service.handle({ kind: 'pair', code: 'Q9W8E7R6', replace: true }, extensionPage);
    const second = String(secrets.get('token'));
    expect(second).not.toBe(first);
    expect(world.tokens.has(first)).toBe(false);
    expect(world.tokens.has(second)).toBe(true);
  });
});

describe('the popup', () => {
  it('asks to be paired while there is no token', async () => {
    const { service } = setup();
    expect(await service.handle({ kind: 'popup' }, extensionPage)).toEqual({
      paired: false,
      settings: {
        notifyItemSold: true,
        notifyToConfirm: true,
        notifyBuyerAccepted: true,
        notifyPaid: true,
        inventoryOverlay: true,
      },
      siteOrigin: SITE,
      disconnectUnconfirmed: false,
    });
  });

  it('shows the API’s answer, and the newest sale to send as the alert', async () => {
    const { service } = await paired();
    const state = await service.handle({ kind: 'popup' }, extensionPage);
    if (!state.paired) throw new Error('expected paired');
    expect(state.popup?.available).toEqual({ amount: '24917', currency: 'USD' });
    expect(state.alert?.orderId).toBe(STUB_ORDERS.toSend);
    await service.handle({ kind: 'alert_seen', orderId: STUB_ORDERS.toSend }, extensionPage);
    const again = await service.handle({ kind: 'popup' }, extensionPage);
    expect(again.paired && again.alert).toBe(null);
  });

  it('forgets a token the API no longer takes, and asks to pair again', async () => {
    const { service, world, secrets, local } = await paired();
    await service.handle({ kind: 'pause', on: true }, extensionPage);
    const kept = ['knownSaleStates', 'pausedUntil'];
    expect(kept.filter((key) => local.has(key))).toEqual(kept);
    world.tokens.clear();
    const state = await service.handle({ kind: 'popup' }, extensionPage);
    expect(state.paired).toBe(false);
    expect(secrets.has('token')).toBe(false);
    // And with it what was kept of that connection, as when the seller ends it.
    expect(kept.filter((key) => local.has(key))).toEqual([]);
  });

  it('may not be asked for by a script on a Steam page', async () => {
    const { service } = await paired();
    await expect(
      service.handle({ kind: 'popup' }, steamPage('https://steamcommunity.com/id/x/inventory/')),
    ).rejects.toThrow('A Steam page may not ask for popup');
  });
});

describe('notifications', () => {
  it('tells of a new sale to send and of an offer the buyer accepted, not of what was there', async () => {
    const { service, world, notifications } = await paired();
    expect(notifications).toEqual([]);
    // Steam answers nothing here: what a follow says of that is not looked at.
    world.salesToFollow = [];
    const sent = world.popup.sales.find((sale) => sale.orderId === STUB_ORDERS.sent);
    if (sent === undefined) throw new Error('fixture');
    world.popup = {
      ...world.popup,
      sales: [
        ...world.popup.sales.map((sale) =>
          sale.orderId === STUB_ORDERS.sent
            ? { ...sale, state: { state: 'in_protection' as const, earliestAt: NOW.toISOString() } }
            : sale,
        ),
        {
          ...sent,
          orderId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
          reference: 'FL-ZZ2345',
          state: { state: 'to_send', sendBy: NOW.toISOString(), buyerTradeUrl: STUB_TRADE_URL },
        },
      ],
    };
    await service.poll();
    expect(notifications).toEqual([
      {
        id: 'accepted:FL-3HX8PN',
        title: 'Buyer accepted',
        message: 'AK-47 | Wild Lotus. $208.84 pays from 20 Nov.',
        button: 'View sale',
      },
      {
        id: 'sold:FL-ZZ2345',
        title: 'Sold: AK-47 | Wild Lotus',
        message: 'Sending the offer now. You get $208.84.',
        button: 'View sale',
      },
    ]);
  });

  it('tells of the first sale of a seller who had none open, and not of those a new connection finds', async () => {
    const { service, world, notifications, local } = setup();
    const { sales } = world.popup;
    world.salesToFollow = [];
    world.popup = { ...world.popup, sales: [] };
    const pairs = { kind: 'pair', code: STUB_PAIRING_CODE, replace: false } as const;
    await service.handle(pairs, extensionPage);
    await service.poll();
    world.popup = { ...world.popup, sales: sales.slice(0, 1) };
    await service.poll();
    await service.poll();
    expect(notifications.map((notice) => notice.id)).toEqual(['sold:FL-7K2M9Q']);
    await service.handle({ kind: 'disconnect' }, extensionPage);
    expect(local.has('knownSaleStates')).toBe(false);
    world.popup = { ...world.popup, sales };
    world.pairingCodes.add(STUB_PAIRING_CODE);
    await service.handle(pairs, extensionPage);
    expect(notifications).toHaveLength(1);
  });

  it('tells once that a sale it had followed is paid, with the amount, and not of one it never saw', async () => {
    const { service, world, notifications } = await paired();
    world.salesToFollow = [];
    const [first, ...rest] = [...world.popup.sales].reverse();
    if (first === undefined) throw new Error('fixture');
    const paid = { ...first, state: { state: 'paid' as const, paidAt: NOW.toISOString() } };
    const unseen = { ...paid, orderId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d' };
    world.popup = { ...world.popup, sales: rest, paidLately: [paid, unseen] };
    await service.poll();
    await service.poll();
    expect(notifications).toEqual([
      {
        id: 'paid:FL-M9TB4E',
        title: 'Paid: +$116.41',
        message: 'Steam’s protection ended for AK-47 | Bloodsport. The money is in your balance.',
        button: 'View sale',
      },
    ]);
  });

  it('opens the sale on Floatline, or Steam, on a press; an id it does not know opens nothing', async () => {
    const { service, opened } = await paired();
    await service.noticePressed('sold:FL-7K2M9Q');
    await service.noticePressed('canceled:FL-7K2M9Q:7300000002');
    await service.noticePressed('hidden:steam');
    // Steam that refuses the sign-in, which its page does not mend: Floatline says what buyers see.
    await service.noticePressed('hidden:listings');
    // What an earlier version left in the browser's list.
    await service.noticePressed(`sold:${STUB_ORDERS.toSend}`);
    expect(opened).toEqual([
      `${SITE}/list?sale=FL-7K2M9Q`,
      `${SITE}/list?sale=FL-7K2M9Q`,
      'https://steamcommunity.com/login/home/?goto=my%2Ftradeoffers',
      `${SITE}/list?tab=mine`,
    ]);
  });

  it('stays quiet when the seller turned them off', async () => {
    const { service, world, notifications } = await paired();
    world.salesToFollow = [];
    await service.handle(
      {
        kind: 'settings',
        settings: {
          notifyItemSold: false,
          notifyToConfirm: false,
          notifyBuyerAccepted: false,
          notifyPaid: false,
          inventoryOverlay: true,
        },
      },
      extensionPage,
    );
    const [first, , , protection] = world.popup.sales;
    if (first === undefined || protection === undefined) throw new Error('fixture');
    const paid = { ...protection, state: { state: 'paid' as const, paidAt: NOW.toISOString() } };
    world.popup = {
      ...world.popup,
      paidLately: [paid],
      sales: [
        ...world.popup.sales.filter((sale) => sale !== protection),
        { ...first, orderId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e', reference: 'FL-ZZ2346' },
      ],
    };
    await service.poll();
    expect(notifications).toEqual([]);
  });
});

describe('the trade offer page', () => {
  it('finds the sale of the tab opened from the popup, by the tab and the buyer’s link', async () => {
    const { service, opened } = await paired();
    expect(
      await service.handle({ kind: 'open_sale', orderId: STUB_ORDERS.toSend }, extensionPage),
    ).toEqual({
      opened: true,
      problem: null,
      fallback: null,
    });
    expect(opened).toEqual([STUB_TRADE_URL]);
    const { sale } = await service.handle(
      { kind: 'trade_page_sale', pageUrl: STUB_TRADE_URL },
      steamPage(STUB_TRADE_URL, 41),
    );
    expect(sale?.orderId).toBe(STUB_ORDERS.toSend);
  });

  it('opens no link that is not a true Steam trade link, and draws no panel for it', async () => {
    const { service, world, opened } = await paired();
    const lookAlike =
      'https://steamcommunity.com.evil.example/tradeoffer/new/?partner=4294500001&token=Xq7Lm2Pe';
    world.salesToSend = world.salesToSend.map((sale) => ({ ...sale, buyerTradeUrl: lookAlike }));
    expect(
      await service.handle({ kind: 'open_sale', orderId: STUB_ORDERS.toSend }, extensionPage),
    ).toEqual({
      opened: false,
      problem: {
        message: 'This sale’s trade link is not a Steam trade link, so it was not opened.',
        retry: false,
      },
      fallback: null,
    });
    expect(opened).toEqual([]);
    // A link to another buyer than the sale's is refused alike.
    world.salesToSend = world.salesToSend.map((sale) => ({
      ...sale,
      buyerTradeUrl: 'https://steamcommunity.com/tradeoffer/new/?partner=4294500010&token=Xq7Lm2Pe',
    }));
    expect(
      (await service.handle({ kind: 'open_sale', orderId: STUB_ORDERS.toSend }, extensionPage))
        .opened,
    ).toBe(false);
    const other = 'https://steamcommunity.com/tradeoffer/new/?partner=4294500010&token=Xq7Lm2Pe';
    expect(
      (await service.handle({ kind: 'trade_page_sale', pageUrl: other }, steamPage(other))).sale,
    ).toBeNull();
  });

  it('finds the sale of a buyer’s link opened by hand, and none for another link or page', async () => {
    const { service } = await paired();
    const byLink = await service.handle(
      { kind: 'trade_page_sale', pageUrl: STUB_TRADE_URL },
      steamPage(STUB_TRADE_URL),
    );
    expect(byLink.sale?.orderId).toBe(STUB_ORDERS.toSend);
    const other = 'https://steamcommunity.com/tradeoffer/new/?partner=4294500010&token=Zz';
    expect(
      (await service.handle({ kind: 'trade_page_sale', pageUrl: other }, steamPage(other))).sale,
    ).toBeNull();
    const inventory = 'https://steamcommunity.com/id/x/inventory/';
    expect(
      (await service.handle({ kind: 'trade_page_sale', pageUrl: inventory }, steamPage(inventory)))
        .sale,
    ).toBeNull();
  });

  it('reports the offer Steam sent, with Steam’s confirmation, once', async () => {
    const { service, world } = await paired();
    const outcome = await service.handle(
      { kind: 'report_offer', orderId: STUB_ORDERS.toSend, body: reportBody(world) },
      steamPage(STUB_TRADE_URL),
    );
    expect(outcome).toEqual({ state: 'reported' });
    expect(world.reports).toEqual([{ orderId: STUB_ORDERS.toSend, body: reportBody(world) }]);
  });

  it('does not report an offer that is not the sale’s', async () => {
    const { service, world } = await paired();
    const outcome = await service.handle(
      {
        kind: 'report_offer',
        orderId: STUB_ORDERS.toSend,
        body: { ...reportBody(world), assetIds: [STUB_ASSETS.sold, STUB_ASSETS.other] },
      },
      steamPage(STUB_TRADE_URL),
    );
    expect(outcome.state).toBe('refused');
    expect(world.reports).toEqual([]);
  });

  it('keeps a report Floatline could not be reached for, and sends it on the next look', async () => {
    let reachable = true;
    const { service, world } = await paired({ reachable: () => reachable });
    await service.handle(
      { kind: 'trade_page_sale', pageUrl: STUB_TRADE_URL },
      steamPage(STUB_TRADE_URL),
    );
    reachable = false;
    const outcome = await service.handle(
      { kind: 'report_offer', orderId: STUB_ORDERS.toSend, body: reportBody(world) },
      steamPage(STUB_TRADE_URL),
    );
    expect(outcome).toEqual({ state: 'queued' });
    expect(world.reports).toEqual([]);
    reachable = true;
    await service.poll();
    expect(world.reports).toEqual([{ orderId: STUB_ORDERS.toSend, body: reportBody(world) }]);
  });
});

describe('cancelling an offer', () => {
  it('lists the offers to cancel and the ones the Steam app must still confirm', async () => {
    const { service } = await paired();
    const state = await service.handle(
      { kind: 'sent_offers_page' },
      steamPage('https://steamcommunity.com/id/x/tradeoffers/sent/'),
    );
    expect(state).toEqual({
      cancel: [
        {
          orderId: STUB_ORDERS.cancel,
          tradeOfferId: '7300000002',
          reference: 'FL-Q5WD2R',
          itemName: 'M4A1-S | Printstream',
        },
      ],
      awaitingConfirmation: [{ tradeOfferId: '7300000001', reference: 'FL-3HX8PN' }],
    });
  });

  it('reports a cancelled offer only for the sale told to cancel that very offer', async () => {
    const { service, world } = await paired();
    const page = steamPage('https://steamcommunity.com/id/x/tradeoffers/sent/');
    const wrongOffer = await service.handle(
      { kind: 'report_cancelled', orderId: STUB_ORDERS.cancel, tradeOfferId: '7300000003' },
      page,
    );
    expect(wrongOffer.state).toBe('refused');
    expect(world.cancelled).toEqual([]);
    const right = await service.handle(
      { kind: 'report_cancelled', orderId: STUB_ORDERS.cancel, tradeOfferId: '7300000002' },
      page,
    );
    expect(right).toEqual({ state: 'reported' });
    expect(world.cancelled).toEqual([STUB_ORDERS.cancel]);
  });
});

describe('Steam’s API key page', () => {
  it('has the warning said on the toolbar’s button for its own tab, linked or not, and no other page has', async () => {
    const { service, tabBadges, world } = setup();
    const keyPage = 'https://steamcommunity.com/dev/apikey?l=english';
    await service.handle({ kind: 'key_page', warns: true }, steamPage(keyPage, 7));
    await service.handle({ kind: 'key_page', warns: false }, steamPage(keyPage, 7));
    for (const url of [
      'https://steamcommunity.com/id/someone/inventory/',
      'https://steamcommunity.com/dev/apikeys',
      'https://steamcommunity.com.evil.example/dev/apikey',
    ]) {
      await service.handle({ kind: 'key_page', warns: true }, steamPage(url, 8));
    }
    expect(tabBadges).toEqual([
      [7, 'Scam warning'],
      [7, null],
    ]);
    // Floatline hears nothing of it.
    expect(world.requests).toEqual([]);
  });
});

describe('the inventory overlay', () => {
  it('answers Floatline’s last read, or that it is off or not paired', async () => {
    const page = steamPage('https://steamcommunity.com/id/x/inventory/');
    const unpaired = setup();
    expect(await unpaired.service.handle({ kind: 'inventory_overlay' }, page)).toEqual({
      state: 'not_paired',
    });
    const { service } = await paired();
    const answered = await service.handle({ kind: 'inventory_overlay' }, page);
    expect(answered.state === 'answered' && answered.inventory.state).toBe('read');
    await service.handle(
      {
        kind: 'settings',
        settings: {
          notifyItemSold: true,
          notifyToConfirm: true,
          notifyBuyerAccepted: true,
          notifyPaid: true,
          inventoryOverlay: false,
        },
      },
      extensionPage,
    );
    expect(await service.handle({ kind: 'inventory_overlay' }, page)).toEqual({ state: 'off' });
  });
});

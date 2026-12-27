/**
 * Following the seller's sales on Steam, sending the offer and cancelling it, through the worker's
 * service as the browser runs it: the stub API and the fake Steam answer, and everything that
 * leaves the worker (to the API, into storage, in an answer to anyone) is looked at.
 */
import { describe, expect, it, vi } from 'vitest';
import { createHttpApi } from '../src/api/client.ts';
import type { ExtensionSaleToFollow } from '../src/contract.ts';
import {
  createStubWorld,
  stubFetch,
  STUB_BUYER_ACCOUNT_ID,
  STUB_BUYER_STEAM_ID,
  STUB_ORDERS,
  STUB_PAIRING_CODE,
  STUB_SELLER_STEAM_ID,
  STUB_TRADE_URL,
} from '../src/api/stub.ts';
import type { StubWorld } from '../src/api/stub.ts';
import type { BrowserNotice } from '../src/background/notices.ts';
import { COOKIE_LOOK_GAP_MS, createService, LOOK_GAP_MS } from '../src/background/service.ts';
import { sendAnswerToSite } from '../src/background/site-pairing.ts';
import type { Platform, Sender } from '../src/background/service.ts';
import { selectObservations } from '../src/background/steam/select.ts';
import type { SteamAccess } from '../src/background/trading.ts';
import { readOffer, readSignInCookies, readTrade } from '../src/background/steam/answers.ts';
import { DEVELOPMENT_EXTENSION_ID } from '../src/manifest.ts';
import { rulesOfferOut } from '../src/sale/send-answer.ts';
import { formatDateTime, formatTime } from '../src/ui/format.ts';
import {
  createFakeSteam,
  endSession,
  FAKE_ACCESS_TOKEN,
  FAKE_SESSION_ID,
  fakeSteamAccess,
  fakeToken,
  OTHER_STEAM_ID,
  signInAs,
} from './support/fake-steam.ts';
import type { FakeSteamWorld } from './support/fake-steam.ts';

const NOW = new Date('2026-11-20T12:00:00Z');
const API = 'http://127.0.0.1:3200';
const SITE = 'https://floatline.test';
const ORIGINS = { community: 'https://steamcommunity.com', api: 'https://api.steampowered.com' };
const page: Sender = { from: 'extension_page' };
const site: Sender = { from: 'site' };

interface Setup {
  readonly local?: Map<string, unknown>;
  readonly session?: Map<string, unknown>;
  readonly steam?: FakeSteamWorld;
  /** What becomes of the rule that sets the send's `Referer`. */
  readonly headerRule?: 'taken' | 'refused' | 'lost';
  /** How far this machine's clock runs ahead of Steam's. */
  readonly clockAheadMinutes?: number;
  /** The tab that a page opened behind the seller's own is in; none, where the browser has no window for it. */
  readonly behind?: number;
  /** The worker's waits end as the test's own clock passes them (`pass`), and not by the browser's. */
  readonly ownWaits?: boolean;
  /** The browser shows none of the worker's alerts. */
  readonly refusesAlerts?: boolean;
}

function setup(options: Setup = {}) {
  const world = createStubWorld(NOW, DEVELOPMENT_EXTENSION_ID);
  const steam = options.steam ?? createFakeSteam(NOW);
  const local = options.local ?? new Map<string, unknown>();
  const session = options.session ?? new Map<string, unknown>();
  const secrets = new Map<string, string>();
  const notifications: BrowserNotice[] = [];
  const badges: string[] = [];
  const tabs: string[] = [];
  /** Everything written anywhere, as text, to look for secrets in. */
  const written: string[] = [];
  let now = NOW;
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
      written.push(`${key} ${JSON.stringify(value ?? null)}`);
      local.set(key, value);
      return Promise.resolve();
    },
    removeLocal: (key) => {
      local.delete(key);
      return Promise.resolve();
    },
    readSession: (key) => Promise.resolve(session.get(key)),
    writeSession: (key, value) => {
      written.push(`${key} ${JSON.stringify(value ?? null)}`);
      session.set(key, value);
      return Promise.resolve();
    },
    openTab: (url) => {
      tabs.push(url);
      return Promise.resolve(41);
    },
    openTabBehind: () => Promise.resolve(options.behind ?? null),
    closeTabBehind: () => Promise.resolve(),
    notify: (notice) => {
      if (options.refusesAlerts === true) return Promise.reject(new Error('No alerts here'));
      notifications.push(notice);
      return Promise.resolve();
    },
    setTabBadge: () => Promise.resolve(),
    setBadge: (text, title, tone) => {
      badges.push(text === '' ? '' : `${tone} ${text} ${title}`);
      return Promise.resolve();
    },
    browserName: () => 'Chrome on macOS',
  };
  const asked = fakeSteamAccess(steam, ORIGINS, options.headerRule);
  // A browser pairs as the seller only: a test of what Steam says later pairs before that.
  const pairing = { asSeller: false };
  const access: SteamAccess = {
    ...asked,
    cookies: () =>
      pairing.asSeller
        ? Promise.resolve(readSignInCookies(`${STUB_SELLER_STEAM_ID}%7C%7C`, null))
        : asked.cookies(),
  };
  let clockAhead = options.clockAheadMinutes ?? 0;
  const clock = () => new Date(now.getTime() + clockAhead * 60_000);
  /** `holds`: what is asked now is answered as things are now, once this is done. */
  const floatline: { reachable: boolean; holds: Promise<void> | null } = {
    reachable: true,
    holds: null,
  };
  const answered = stubFetch(world);
  const api = createHttpApi(API, async (input, init) => {
    if (!floatline.reachable) throw new TypeError('Failed to fetch');
    const { holds } = floatline;
    const answer = await answered(input, init);
    await holds;
    return answer;
  });
  const waiting: { readonly until: number; readonly wake: () => void }[] = [];
  const wait = (ms: number) =>
    new Promise<void>((wake) => {
      waiting.push({ until: now.getTime() + ms, wake });
    });
  const start = () =>
    createService(api, platform, SITE, {
      steam: access,
      now: clock,
      ...(options.ownWaits === true ? { wait } : {}),
    });
  const service = start();
  const advance = (minutes: number) => {
    now = new Date(now.getTime() + minutes * 60_000);
    steam.now = () => now;
  };
  return {
    world,
    steam,
    local,
    session,
    secrets,
    notifications,
    written,
    badges,
    tabs,
    floatline,
    pairing,
    service,
    advance,
    /** Somebody sets this machine's clock: so many minutes ahead of Steam's, or behind it. */
    setClock: (minutesAhead: number) => {
      clockAhead = minutesAhead;
    },
    /** The browser stops the worker, and wakes another: what the first waited for never comes. */
    restarted: () => {
      waiting.length = 0;
      return start();
    },
    /** So many seconds go by, one at a time, with all that the worker does in each. */
    pass: async (seconds: number) => {
      for (let second = 0; second < seconds; second += 1) {
        advance(1 / 60);
        for (const due of waiting.filter(({ until }) => until <= now.getTime())) {
          waiting.splice(waiting.indexOf(due), 1);
          due.wake();
        }
        await worked();
      }
    },
  };
}

/** Everything the worker can do without waiting is done. */
async function worked(): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function paired(options: Setup = {}) {
  const context = setup(options);
  context.pairing.asSeller = true;
  const outcome = await context.service.handle(
    { kind: 'pair', code: STUB_PAIRING_CODE, replace: false },
    page,
  );
  context.pairing.asSeller = false;
  expect(outcome.paired).toBe(true);
  // A second stub world for a restarted worker shares the API's tokens.
  return context;
}

/** Leaves out the sales at these steps, which the worker would act on by itself in a follow. */
function without(world: StubWorld, ...steps: ExtensionSaleToFollow['step'][]): void {
  world.salesToFollow = world.salesToFollow.filter((sale) => !steps.includes(sale.step));
}

function steamCalls(steam: FakeSteamWorld): string[] {
  return steam.requests.map((request) => `${request.method} ${request.host} ${request.path}`);
}

function sends(steam: FakeSteamWorld): number {
  return steam.requests.filter((request) => request.path === '/tradeoffer/new/send').length;
}

describe('following', () => {
  it('asks Steam nothing at all when there is no sale to follow', async () => {
    const { service, world, steam } = await paired();
    world.salesToFollow = [];
    await service.follow();
    expect(steam.requests).toEqual([]);
    expect(world.observations).toEqual([]);
  });

  it('does nothing on Steam while it is signed out, and the popup says so', async () => {
    const steam = createFakeSteam(NOW);
    steam.signedIn = null;
    const { service, world } = await paired({ steam });
    await service.follow();
    expect(steamCalls(steam)).toEqual(['GET community /']);
    expect(world.observations).toEqual([]);
    const state = await service.handle({ kind: 'popup' }, page);
    expect(state.paired && state.steam).toBe('signed_out');
  });

  it('does nothing on Steam while it is signed in as another account', async () => {
    const { service, world, steam } = await paired();
    signInAs(steam, OTHER_STEAM_ID);
    await service.follow();
    expect(steamCalls(steam)).toEqual([]);
    expect(world.observations).toEqual([]);
    expect(
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({
      state: 'not_sent',
      reason: 'steam_other_account',
    });
    expect(sends(steam)).toBe(0);
    const state = await service.handle({ kind: 'popup' }, page);
    expect(state.paired && state.steam).toBe('other_account');
  });

  it('reports exactly the offers and trades of the followed sales, and nothing else', async () => {
    const { service, world, steam } = await paired();
    without(world, 'send');
    world.salesToFollow = world.salesToFollow.map((sale) =>
      sale.step === 'cancel_offer' ? { ...sale, step: 'watch' } : sale,
    );
    await service.follow();
    expect(steamCalls(steam)).toEqual([
      'GET api /IEconService/GetTradeOffers/v1/',
      'GET api /IEconService/GetTradeHistory/v1/',
    ]);
    expect(world.observations).toHaveLength(1);
    const [report] = world.observations;
    expect(report?.steamId).toBe(world.sellerSteamId);
    expect(report?.offers.map((offer) => offer.tradeOfferId).sort()).toEqual([
      '7300000001',
      '7300000002',
    ]);
    // The undone trade, and the trade that undid it; not the trade with someone else, nor the
    // one with the buyer of an item no sale holds.
    expect(report?.trades.map((trade) => trade.tradeId).sort()).toEqual([
      '5100000001',
      '5100000004',
    ]);
    const undone = report?.trades.find((trade) => trade.tradeId === '5100000001');
    expect(undone).toMatchObject({
      partnerSteamId: STUB_BUYER_STEAM_ID,
      status: 12,
      given: [{ appId: '730', contextId: '2', assetId: '41000000075', newAssetId: '43000000075' }],
    });
    const text = JSON.stringify(world.observations);
    for (const unrelated of [
      '7300000077',
      '7300000078',
      '5100000002',
      '5100000005',
      OTHER_STEAM_ID,
    ]) {
      expect(text).not.toContain(unrelated);
    }
    const state = await service.handle({ kind: 'popup' }, page);
    expect(state.paired && state.follow[STUB_ORDERS.protection]).toMatchObject({
      tradeStatus: 12,
    });
  });

  it('reads the trade history back page by page to the oldest followed sale', async () => {
    const { service, world, steam } = await paired();
    without(world, 'send', 'cancel_offer');
    // 250 newer trades with someone else push the sale's trade to the third page.
    for (let index = 0; index < 250; index += 1) {
      steam.trades.push({
        tradeid: String(5_200_000_000 + index),
        steamid_other: OTHER_STEAM_ID,
        time_init: Math.floor(NOW.getTime() / 1000) - 60 - index,
        status: 3,
        assets_given: [],
      });
    }
    await service.follow();
    const history = steam.requests.filter((request) => request.path.includes('GetTradeHistory'));
    expect(history.length).toBe(3);
    expect(history[1]?.query.start_after_tradeid).toBeDefined();
    expect(world.observations[0]?.trades.map((trade) => trade.tradeId).sort()).toEqual([
      '5100000001',
      '5100000004',
    ]);
  });

  it('reads strictly what decides and leniently the rest', () => {
    const base = {
      tradeofferid: '7300000005',
      accountid_other: 4_294_500_001,
      trade_offer_state: '9',
      items_to_give: [{ appid: 730, contextid: 2, assetid: '41000000017' }],
      time_created: 1_790_000_000,
    };
    expect(readOffer(base)).toMatchObject({ state: 9, itemsToReceive: [], tradeId: null });
    // An id as a number Steam's size cannot hold exactly, a state out of range, an item
    // without its id: not read at all.
    expect(readOffer({ ...base, tradeofferid: 2 ** 60 })).toBeNull();
    expect(readOffer({ ...base, trade_offer_state: 256 })).toBeNull();
    expect(readOffer({ ...base, items_to_give: [{ appid: 730, contextid: '2' }] })).toBeNull();
    expect(
      readTrade({
        tradeid: '5100000009',
        steamid_other: STUB_BUYER_STEAM_ID,
        status: 3,
        time_init: 1,
      }),
    ).toMatchObject({ given: [], received: [], rollbackTradeId: null });
    expect(readTrade({ tradeid: '5100000009', status: 3, time_init: 1 })).toBeNull();
  });

  it('chooses an offer to the buyer giving the copy even when the sale names none', () => {
    const sale = createStubWorld(NOW, DEVELOPMENT_EXTENSION_ID).salesToFollow[0];
    if (sale === undefined) throw new Error('fixture');
    const offer = readOffer({
      tradeofferid: '7300000044',
      accountid_other: STUB_BUYER_ACCOUNT_ID,
      trade_offer_state: 2,
      items_to_give: [{ appid: 730, contextid: '2', assetid: sale.copy.assetId }],
      time_created: 1_790_000_000,
    });
    const toSomeoneElse = readOffer({
      tradeofferid: '7300000045',
      accountid_other: 4_294_500_010,
      trade_offer_state: 2,
      items_to_give: [{ appid: 730, contextid: '2', assetid: sale.copy.assetId }],
      time_created: 1_790_000_000,
    });
    if (offer === null || toSomeoneElse === null) throw new Error('fixture');
    expect(selectObservations([sale], [offer, toSomeoneElse], []).offers).toEqual([offer]);
  });
});

describe('the limit on reports', () => {
  it('reports at most once per follow and at most twelve times in ten minutes, however asked', async () => {
    const { service, world } = await paired();
    for (let index = 0; index < 30; index += 1) await service.follow();
    expect(world.observations).toHaveLength(12);
    // The popup's own asking adds nothing within a minute of the last follow.
    await service.handle({ kind: 'follow' }, page);
    expect(world.observations).toHaveLength(12);
  });

  it('after Floatline’s 429, reports nothing until its time, then follows on', async () => {
    const { service, world, advance } = await paired();
    world.observationLimit = 1;
    await service.follow();
    await service.follow();
    expect(world.observations).toHaveLength(1);
    expect(world.observationsRefused).toBe(1);
    for (let index = 0; index < 5; index += 1) {
      advance(0.5);
      await service.follow();
    }
    // Paused for the five minutes Floatline said: never asked again meanwhile.
    expect(world.observationsRefused).toBe(1);
    advance(3);
    world.observationLimit = 20;
    await service.follow();
    expect(world.observations).toHaveLength(2);
  });

  it('passes on an offer state and a trade status it does not know', () => {
    expect(
      readOffer({
        tradeofferid: '7300000006',
        accountid_other: 4_294_500_001,
        trade_offer_state: 42,
        time_created: 1_790_000_000,
      })?.state,
    ).toBe(42);
    expect(
      readTrade({
        tradeid: '5100000010',
        steamid_other: STUB_BUYER_STEAM_ID,
        status: 200,
        time_init: 1,
      })?.status,
    ).toBe(200);
  });
});

describe('sending', () => {
  it('sends exactly the sold copy to the buyer, asks for nothing, and reports Steam’s id', async () => {
    const { service, world, steam, notifications } = await paired();
    const outcome = await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    expect(outcome).toMatchObject({
      state: 'sent',
      tradeOfferId: '7300000100',
      confirmation: 'mobile',
      already: false,
      report: { state: 'reported' },
    });
    const post = steam.requests.find((request) => request.path === '/tradeoffer/new/send');
    const form = new URLSearchParams(post?.body ?? '');
    expect(form.get('partner')).toBe(STUB_BUYER_STEAM_ID);
    expect(form.get('sessionid')).toBe(FAKE_SESSION_ID);
    expect(form.get('tradeoffermessage')).toBe('Floatline sale FL-7K2M9Q');
    expect(JSON.parse(form.get('trade_offer_create_params') ?? '')).toEqual({
      trade_offer_access_token: 'Xq7Lm2Pe',
    });
    expect(JSON.parse(form.get('json_tradeoffer') ?? '')).toEqual({
      newversion: true,
      version: 2,
      me: {
        assets: [{ appid: 730, contextid: '2', amount: 1, assetid: '41000000017' }],
        currency: [],
        ready: false,
      },
      them: { assets: [], currency: [], ready: false },
    });
    expect(world.reports).toEqual([
      {
        orderId: STUB_ORDERS.toSend,
        body: {
          tradeOfferId: '7300000100',
          partnerAccountId: STUB_BUYER_ACCOUNT_ID,
          assetIds: ['41000000017'],
          confirmation: 'mobile',
        },
      },
    ]);
    const until = formatDateTime(new Date(NOW.getTime() + 11.7 * 3_600_000));
    expect(notifications).toContainEqual({
      id: 'confirm:FL-7K2M9Q',
      title: 'Confirm the offer in the Steam app',
      message: `Offer #7300000100 for Bayonet | Tiger Tooth (Factory New). Confirm by ${until}.`,
      button: 'View sale',
    });
    // Followed at once after: the new offer is reported as an observation.
    expect(world.observations.at(-1)?.offers.map((offer) => offer.tradeOfferId)).toContain(
      '7300000100',
    );
  });

  it('takes only the sale’s id from the site, and answers it in the agreed shape', async () => {
    const { service, steam } = await paired();
    const outcome = await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, site);
    expect(outcome.state).toBe('sent');
    expect(sends(steam)).toBe(1);
    await expect(service.handle({ kind: 'popup' }, site)).rejects.toThrow(
      'The site may not ask for popup',
    );
  });

  it('two presses at once send one offer', async () => {
    const { service, steam } = await paired();
    const [first, second] = await Promise.all([
      service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
      service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
    ]);
    expect([first.state, second.state].sort()).toEqual(['not_sent', 'sent']);
    expect(sends(steam)).toBe(1);
  });

  it('a second press after the offer went out sends nothing again', async () => {
    const { service, world, steam } = await paired();
    await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    // Even were Floatline still to say "send", the open offer is reported instead.
    world.salesToFollow = createStubWorld(NOW, DEVELOPMENT_EXTENSION_ID).salesToFollow;
    const again = await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    expect(again).toMatchObject({ state: 'sent', already: true, tradeOfferId: '7300000100' });
    expect(sends(steam)).toBe(1);
  });

  it('reports an open offer for the sale already among the sent ones, and sends nothing', async () => {
    const { service, world, steam } = await paired();
    const model = steam.offers[0];
    if (model === undefined) throw new Error('fixture');
    steam.offers.push({
      ...structuredClone(model),
      tradeofferid: '7300000050',
      trade_offer_state: 2,
      items_to_give: [
        {
          appid: 730,
          contextid: '2',
          assetid: '41000000017',
          classid: '1',
          instanceid: '0',
          amount: '1',
          missing: false,
        },
      ],
    });
    const outcome = await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    expect(outcome).toMatchObject({
      state: 'sent',
      already: true,
      tradeOfferId: '7300000050',
      confirmation: 'none',
    });
    expect(sends(steam)).toBe(0);
    expect(world.reports.map((report) => report.body.tradeOfferId)).toEqual(['7300000050']);
  });

  it('stops when Steam would hold the trade on either side', async () => {
    for (const holdDays of [
      { mine: 3, theirs: 0 },
      { mine: 0, theirs: 15 },
    ]) {
      const steam = createFakeSteam(NOW);
      steam.holdDays = holdDays;
      const { service, world } = await paired({ steam });
      const outcome = await service.handle(
        { kind: 'send_offer', orderId: STUB_ORDERS.toSend },
        page,
      );
      expect(outcome).toMatchObject({ state: 'not_sent', reason: 'steam_would_hold' });
      expect(sends(steam)).toBe(0);
      expect(world.reports).toEqual([]);
    }
  });

  it('sends nothing for a sale Floatline is not waiting on, or with a link that is not Steam’s', async () => {
    const { service, world, steam } = await paired();
    expect(
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.protection }, page),
    ).toMatchObject({ state: 'not_sent', reason: 'not_to_send' });
    world.salesToFollow = world.salesToFollow.map((sale) => ({
      ...sale,
      buyerTradeUrl:
        sale.step === 'send'
          ? 'https://steamcommunity.com.evil.example/tradeoffer/new/?partner=4294500001&token=Xq7Lm2Pe'
          : null,
    }));
    expect(
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({ state: 'not_sent', reason: 'not_a_trade_link' });
    expect(steam.requests).toEqual([]);
  });

  it('when Steam refuses, says what Steam said, offers Steam’s page and sends nothing by itself', async () => {
    const steam = createFakeSteam(NOW);
    steam.send = 'refuse';
    const { service, world, advance } = await paired({ steam });
    const outcome = await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    expect(outcome).toMatchObject({
      state: 'not_sent',
      reason: 'steam_refused',
      fallback: 'trade_offer_page',
    });
    expect(outcome.state === 'not_sent' && outcome.problem.message).toContain(
      'You have sent too many trade offers',
    );
    expect(world.reports).toEqual([]);
    // The worker does not try again by itself, now or later.
    advance(10);
    await service.follow();
    expect(sends(steam)).toBe(1);
    const state = await service.handle({ kind: 'popup' }, page);
    expect(state.paired && state.follow[STUB_ORDERS.toSend]?.fallback).toBe('trade_offer_page');
    // The way around still opens Steam's page with the offer to prepare.
    expect(await service.handle({ kind: 'open_sale', orderId: STUB_ORDERS.toSend }, page)).toEqual({
      opened: true,
      problem: null,
      fallback: null,
    });
  });

  it('sends each offer as from Steam’s own new-offer page for its buyer, and keeps nothing of that address', async () => {
    const { service, steam, local, session } = await paired();
    await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    const post = steam.requests.find((request) => request.path === '/tradeoffer/new/send');
    expect(post?.headers.referer).toBe(STUB_TRADE_URL);
    const token = new URL(STUB_TRADE_URL).searchParams.get('token') ?? 'none';
    expect(JSON.stringify([...local, ...session])).not.toContain(token);
  });

  it('a 403 to the offer is Steam refusing it, not Steam signed out, and Steam’s page is the way on', async () => {
    const { service, steam, world } = await paired({ headerRule: 'lost' });
    expect(
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({
      state: 'not_sent',
      reason: 'steam_refused',
      problem: { message: 'Steam refused the offer.' },
      fallback: 'trade_offer_page',
    });
    expect(steam.offers.some((offer) => offer.tradeofferid === '7300000100')).toBe(false);
    expect(world.reports).toEqual([]);
    const state = await service.handle({ kind: 'popup' }, page);
    expect(state.paired && state.steam).toBe('found');
  });

  it('after a lost answer, never sends a second offer: it waits, looks, and finds the first', async () => {
    const steam = createFakeSteam(NOW);
    steam.send = 'lose';
    const { service, world, advance } = await paired({ steam });
    const lost = await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    expect(lost).toMatchObject({
      state: 'not_sent',
      reason: 'steam_unknown',
      fallback: 'sent_offers',
    });
    steam.send = 'ok';
    // Straight after, a press finds Steam's offer among the sent ones and reports it.
    const again = await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    expect(again).toMatchObject({ state: 'sent', already: true, tradeOfferId: '7300000100' });
    expect(sends(steam)).toBe(1);
    expect(world.reports).toHaveLength(1);
    advance(5);
    await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    expect(sends(steam)).toBe(1);
  });

  it('after a lost answer where Steam made nothing, waits two minutes before a press may send', async () => {
    const steam = createFakeSteam(NOW);
    steam.send = 'lose';
    const { service, advance } = await paired({ steam });
    await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    // Steam made no offer after all (it is gone from the list).
    steam.offers = steam.offers.filter((offer) => offer.tradeofferid !== '7300000100');
    steam.send = 'ok';
    expect(
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({ state: 'not_sent', reason: 'wait' });
    expect(sends(steam)).toBe(1);
    advance(3);
    expect(
      (await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page)).state,
    ).toBe('sent');
    expect(sends(steam)).toBe(2);
  });

  it('after a restart mid-send, looks among the sent ones before ever sending again', async () => {
    const steam = createFakeSteam(NOW);
    steam.send = 'lose';
    const first = await paired({ steam });
    await first.service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    const record = first.local.get('sendRecords');
    expect(JSON.stringify(record)).toContain('"outcome":"unknown"');
    // The worker starts again with the same storage: it does not send.
    steam.send = 'ok';
    const restarted = setup({ steam, local: first.local, session: new Map() });
    for (const token of first.world.tokens) restarted.world.tokens.add(token);
    restarted.secrets.set('token', [...first.world.tokens][0] ?? '');
    restarted.advance(10);
    await restarted.service.follow();
    // It found the offer Steam made before the restart, and reported that one.
    expect(sends(steam)).toBe(1);
    expect(restarted.world.reports.map((report) => report.body.tradeOfferId)).toEqual([
      '7300000100',
    ]);
    const pressed = await restarted.service.handle(
      { kind: 'send_offer', orderId: STUB_ORDERS.toSend },
      page,
    );
    // Floatline names that offer now: the press is answered with it, and nothing is sent.
    expect(pressed).toMatchObject({ state: 'sent', already: true, tradeOfferId: '7300000100' });
    expect(sends(steam)).toBe(1);
  });

  it('after a restart mid-send, a press looks among the sent ones and reports what it finds', async () => {
    const steam = createFakeSteam(NOW);
    steam.send = 'lose';
    const first = await paired({ steam });
    await first.service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    steam.send = 'ok';
    const restarted = setup({ steam, local: first.local, session: new Map() });
    for (const token of first.world.tokens) restarted.world.tokens.add(token);
    restarted.secrets.set('token', [...first.world.tokens][0] ?? '');
    restarted.advance(10);
    const pressed = await restarted.service.handle(
      { kind: 'send_offer', orderId: STUB_ORDERS.toSend },
      page,
    );
    expect(pressed).toMatchObject({ state: 'sent', already: true, tradeOfferId: '7300000100' });
    expect(sends(steam)).toBe(1);
  });
});

describe('an offer goes out by itself', () => {
  it('as soon as a follow shows a sale to send, once, and what a sale says to cancel is cancelled', async () => {
    const { service, steam, world } = await paired();
    await service.follow();
    expect(sends(steam)).toBe(1);
    expect(world.reports.map((report) => report.orderId)).toEqual([STUB_ORDERS.toSend]);
    expect(world.cancelled).toEqual([STUB_ORDERS.cancel]);
    await service.follow();
    expect(sends(steam)).toBe(1);
  });

  it('whatever else the stored settings hold, and those the extension knows stay the seller’s', async () => {
    const local = new Map<string, unknown>([
      [
        'settings',
        {
          somethingElse: 'manual',
          notifyItemSold: false,
          notifyBuyerAccepted: true,
          inventoryOverlay: false,
        },
      ],
    ]);
    const { service, steam } = await paired({ local });
    await service.follow();
    expect(sends(steam)).toBe(1);
    const state = await service.handle({ kind: 'popup' }, page);
    // The two switches that came after these were stored are on, as they are for a new seller.
    expect(state.settings).toEqual({
      notifyItemSold: false,
      notifyToConfirm: true,
      notifyBuyerAccepted: true,
      notifyPaid: true,
      inventoryOverlay: false,
    });
  });

  it('even when Steam does not answer about past trades, which a sale to send needs nothing of', async () => {
    const { service, steam, world } = await paired();
    steam.drops.push(...Array<string>(3).fill('/IEconService/GetTradeHistory/v1/'));
    await service.follow();
    expect(sends(steam)).toBe(1);
    expect(world.reports.map((report) => report.orderId)).toEqual([STUB_ORDERS.toSend]);
  });

  it('tells Floatline of the offers first, though Steam does not answer about past trades', async () => {
    const { service, steam, world } = await paired();
    steam.drops.push(...Array<string>(3).fill('/IEconService/GetTradeHistory/v1/'));
    let reportsBefore: number | null = null;
    steam.whenAsked = (path) => {
      if (path === '/tradeoffer/new/send') reportsBefore = world.observations.length;
    };
    await service.follow();
    expect(sends(steam)).toBe(1);
    expect(reportsBefore).toBe(1);
    expect(world.observations[0]).toMatchObject({ trades: [] });
    expect(world.observations[0]?.offers.map((offer) => offer.tradeOfferId)).toContain(
      '7300000001',
    );
  });

  it('keeps what was last seen of a trade while Steam does not answer about past ones', async () => {
    const { service, steam } = await paired();
    const undone = async () => {
      const state = await service.handle({ kind: 'popup' }, page);
      return state.paired && state.follow[STUB_ORDERS.protection]?.tradeStatus;
    };
    await service.follow();
    expect(await undone()).toBe(12);
    steam.drops.push(...Array<string>(3).fill('/IEconService/GetTradeHistory/v1/'));
    await service.follow();
    expect(await undone()).toBe(12);
  });

  describe('an offer for the sale made elsewhere, that Floatline does not name', () => {
    /** Made a minute ago, after the sale; Floatline goes on asking for one whatever is reported. */
    const madeElsewhere = async (state: number, madeAt = NOW) => {
      const context = await paired();
      without(context.world, 'cancel_offer');
      exactOffer(context.steam, '7300000200', '41000000017', 1);
      const offer = context.steam.offers.at(-1);
      if (offer === undefined) throw new Error('fixture');
      offer.trade_offer_state = state;
      offer.time_created = Math.floor(madeAt.getTime() / 1000);
      return context;
    };

    for (const [what, state] of [
      ['the buyer accepted', 3],
      ['the buyer accepted and Steam holds', 11],
    ] as const) {
      for (const history of ['answers', 'does not answer'] as const) {
        it(`that ${what}: nothing is sent, by itself or on a press, when the history ${history}`, async () => {
          const { service, steam, world, notifications } = await madeElsewhere(state);
          if (history === 'does not answer') {
            steam.drops.push(...Array<string>(3).fill('/IEconService/GetTradeHistory/v1/'));
          }
          await service.follow();
          expect(world.observations[0]?.offers.map((offer) => offer.tradeOfferId)).toContain(
            '7300000200',
          );
          const pressed = await service.handle(
            { kind: 'send_offer', orderId: STUB_ORDERS.toSend },
            page,
          );
          expect(pressed).toMatchObject({ state: 'not_sent', reason: 'already_sent' });
          expect(sends(steam)).toBe(0);
          // It went, so nobody is told that it did not.
          expect(notifications.map((item) => item.title)).not.toContain('Offer not sent');
        });
      }
    }

    it.each([
      ['declined', 7],
      ['canceled', 6],
      ['expired', 5],
    ])('that was %s: the sale is sent as ever, once', async (_what, state) => {
      const { service, steam } = await madeElsewhere(state);
      await service.follow();
      await service.follow();
      expect(sends(steam)).toBe(1);
    });

    it('of an earlier sale of the same skin to that buyer stops nothing', async () => {
      const { service, steam } = await madeElsewhere(3, new Date(NOW.getTime() - 9 * 86_400_000));
      await service.follow();
      expect(sends(steam)).toBe(1);
    });
  });

  it('stops when Steam’s own offer page is another account’s, though the session was the seller’s', async () => {
    const { service, steam, world } = await paired();
    without(world, 'cancel_offer');
    // The browser changed accounts between the session and the page.
    steam.whenAsked = (path) => {
      if (path === '/tradeoffer/new/') steam.signedIn = OTHER_STEAM_ID;
    };
    const outcome = await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    expect(outcome).toMatchObject({
      state: 'not_sent',
      reason: 'steam_other_account',
      problem: {
        message: 'Steam is signed in to another account in this browser. Nothing was sent.',
      },
    });
    expect(sends(steam)).toBe(0);
  });

  /** Each guard a pressed Send has, with what it leaves: no request to Steam's send. */
  it.each<[string, (context: Awaited<ReturnType<typeof paired>>) => void]>([
    [
      'Steam is another account',
      ({ steam }) => {
        signInAs(steam, OTHER_STEAM_ID);
      },
    ],
    [
      'Steam is signed out',
      ({ steam }) => {
        steam.signedIn = null;
      },
    ],
    [
      'Steam would hold the trade',
      ({ steam }) => {
        steam.holdDays = { mine: 0, theirs: 15 };
      },
    ],
    [
      'the buyer’s link is not Steam’s',
      ({ world }) => {
        world.salesToFollow = world.salesToFollow.map((sale) =>
          sale.step === 'send'
            ? { ...sale, buyerTradeUrl: 'https://steamcommunity.com.evil.example/tradeoffer/new/' }
            : sale,
        );
      },
    ],
    [
      'an offer of the seller’s own to this buyer gives the item with something else',
      ({ steam }) => {
        exactOffer(steam, '7300000095', '41000000017', 5);
        const item = steam.offers.at(-1)?.items_to_give?.[0];
        if (item === undefined) throw new Error('fixture');
        steam.offers.at(-1)?.items_to_give?.push({ ...item, assetid: '41000000025' });
      },
    ],
  ])('but not while %s, and the browser says why, once', async (_why, stand) => {
    const context = await paired();
    stand(context);
    for (let round = 0; round < 3; round += 1) {
      await context.service.follow();
      context.advance(3);
    }
    expect(sends(context.steam)).toBe(0);
    expect(context.world.reports).toEqual([]);
    const told = context.notifications.filter((item) => item.title === 'Offer not sent');
    expect(told).toHaveLength(1);
    expect(told[0]?.message).toMatch(/^FL-7K2M9Q: ./);
  });

  it('and one at a time with a press, from the popup and the site: one offer', async () => {
    const { service, steam } = await paired();
    await Promise.all([
      service.follow(),
      service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
      service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, site),
    ]);
    expect(sends(steam)).toBe(1);
  });

  it('says nothing of an offer not sent when the buyer took it before Floatline knew of it', async () => {
    const { service, steam, world, notifications } = await paired();
    const { salesToFollow } = world;
    await service.follow();
    const offer = steam.offers.find((one) => one.tradeofferid === '7300000100');
    if (offer === undefined) throw new Error('fixture');
    offer.trade_offer_state = 3;
    // The report was lost: Floatline still waits for the offer.
    world.salesToFollow = salesToFollow;
    await service.follow();
    expect(sends(steam)).toBe(1);
    expect(notifications.map((item) => item.title)).not.toContain('Offer not sent');
    const state = await service.handle({ kind: 'popup' }, page);
    expect(state.paired && state.tried).toEqual([]);
  });

  it('never again after a try that did not go through: the browser says so, and only a press sends, over a restart too', async () => {
    const steam = createFakeSteam(NOW);
    steam.send = 'refuse';
    const first = await paired({ steam });
    await first.service.follow();
    first.advance(3);
    await first.service.follow();
    expect(sends(steam)).toBe(1);
    const told = first.notifications.filter((item) => item.title === 'Offer not sent');
    expect(told.map((item) => item.id)).toEqual(['not-sent:FL-7K2M9Q']);
    expect(told[0]?.message).toContain('You have sent too many trade offers');

    // Steam ruled that one out: nothing of it can be out.
    const refused = await first.service.handle({ kind: 'popup' }, page);
    expect(refused.paired && [refused.tried, refused.maybeOut]).toEqual([[STUB_ORDERS.toSend], []]);

    // The browser is closed and opened: what its session held is gone, what was tried is not.
    steam.send = 'ok';
    const restarted = setup({ steam, local: first.local, session: new Map() });
    for (const token of first.world.tokens) restarted.world.tokens.add(token);
    restarted.secrets.set('token', [...first.world.tokens][0] ?? '');
    const state = await restarted.service.handle({ kind: 'popup' }, page);
    expect(state.paired && state.tried).toEqual([STUB_ORDERS.toSend]);
    expect(state.paired && state.alert).toBeNull();
    restarted.advance(60);
    await restarted.service.follow();
    expect(sends(steam)).toBe(1);
    // Told once a reason, the restart forgets none of it.
    expect(restarted.notifications.map((item) => item.title)).not.toContain('Offer not sent');
    const pressed = await restarted.service.handle(
      { kind: 'send_offer', orderId: STUB_ORDERS.toSend },
      page,
    );
    expect(pressed.state).toBe('sent');
    expect(sends(steam)).toBe(2);
  });
});

describe('a press while the worker is at that offer by itself', () => {
  const orderId = STUB_ORDERS.toSend;

  /** The worker's own send has reached Steam, which holds its answer until it is let go. */
  async function atWork(send: FakeSteamWorld['send'] = 'ok', options: Setup = {}) {
    const steam = createFakeSteam(NOW);
    steam.send = send;
    const context = await paired({ steam, ...options });
    let letGo: () => void = () => undefined;
    steam.holdSend = new Promise((resolve) => {
      letGo = resolve;
    });
    const follow = context.service.follow();
    await expect.poll(() => sends(steam)).toBe(1);
    return { ...context, steam, follow, letGo };
  }

  it('waits, and what came of the worker’s send is its answer, for each who pressed: one request', async () => {
    const { service, steam, follow, letGo } = await atWork();
    const presses = [
      service.handle({ kind: 'send_offer', orderId }, page),
      service.handle({ kind: 'send_offer', orderId }, site),
    ];
    await worked();
    letGo();
    for (const pressed of presses) {
      expect(await pressed).toMatchObject({ state: 'sent', tradeOfferId: '7300000100' });
    }
    await follow;
    expect(sends(steam)).toBe(1);
  });

  it('asks Steam for no other where the worker’s own came to nothing or to nobody knows what', async () => {
    for (const [send, reason] of [
      ['refuse', 'steam_refused'],
      ['lose', 'steam_unknown'],
    ] as const) {
      const { service, steam, follow, letGo } = await atWork(send);
      const pressed = service.handle({ kind: 'send_offer', orderId }, page);
      await worked();
      steam.send = 'ok';
      steam.holdSend = null;
      letGo();
      expect(await pressed).toMatchObject({ state: 'not_sent', reason });
      await follow;
      expect(sends(steam)).toBe(1);
    }
  });

  it('goes on with a sale tried before, which the worker looks at and leaves to the press', async () => {
    const steam = createFakeSteam(NOW);
    steam.send = 'refuse';
    const { service, world, advance } = await paired({ steam });
    await service.follow();
    advance(3);
    steam.send = 'ok';
    // Pressed at the moment the worker asks Floatline about the sale, to see that it was tried before.
    const { salesToFollow } = world;
    const pressed: Promise<unknown>[] = [];
    let asked = 0;
    Object.defineProperty(world, 'salesToFollow', {
      get: () => {
        asked += 1;
        if (asked === 2) pressed.push(service.handle({ kind: 'send_offer', orderId }, page));
        return salesToFollow;
      },
    });
    await service.follow();
    expect(await Promise.all(pressed)).toMatchObject([{ state: 'sent', already: false }]);
    expect(sends(steam)).toBe(2);
  });

  it('is answered within twenty seconds where Steam never answers, and nothing else goes for that sale', async () => {
    const { service, steam, follow, letGo, pass } = await atWork('ok', { ownWaits: true });
    let answer: unknown = null;
    void service.handle({ kind: 'send_offer', orderId }, page).then((outcome) => {
      answer = outcome;
    });
    const byHand = service.handle({ kind: 'by_hand_start', orderId }, onSteam);
    await pass(19);
    expect(answer).toBeNull();
    await pass(2);
    expect(answer).toMatchObject({ state: 'not_sent', reason: 'busy' });
    expect(await byHand).toMatchObject({ state: 'not_now', atWork: true });
    expect(sends(steam)).toBe(1);
    letGo();
    await follow;
    expect(sends(steam)).toBe(1);
  });

  it('holds Steam’s own page at once, says to ask again, and answers it once the worker is done', async () => {
    const { service, steam, follow, letGo } = await atWork('refuse');
    const asks = () =>
      service.handle({ kind: 'trade_page_sale', pageUrl: STUB_TRADE_URL }, onSteam);
    expect(await asks()).toMatchObject({
      sale: { orderId },
      notNow: { message: 'The extension is at this offer now. One moment.' },
      atWork: true,
    });
    // Pressed there meanwhile, the page waits as the popup does; so does the site's question.
    const byHand = service.handle({ kind: 'by_hand_start', orderId }, onSteam);
    const allowed = service.handle({ kind: 'by_hand_allowed', orderId }, site);
    await worked();
    letGo();
    // Refused for a reason that rules an offer out: the seller's own may go.
    expect(await byHand).toMatchObject({ state: 'go' });
    expect(await allowed).toEqual({ allowed: true });
    await follow;
    expect(sends(steam)).toBe(1);
  });

  it('on Steam’s own page goes nowhere once the worker’s offer went out', async () => {
    const { service, follow, letGo } = await atWork();
    const byHand = service.handle({ kind: 'by_hand_start', orderId }, onSteam);
    await worked();
    letGo();
    expect(await byHand).toMatchObject({
      state: 'not_now',
      fallback: 'sent_offers',
      atWork: false,
    });
    await follow;
    expect(
      await service.handle({ kind: 'trade_page_sale', pageUrl: STUB_TRADE_URL }, onSteam),
    ).toEqual({ sale: null, notNow: null, atWork: false });
  });
});

describe('sending, paused for an hour', () => {
  const orderId = STUB_ORDERS.toSend;
  const pause = (service: Context['service'], on = true) =>
    service.handle({ kind: 'pause', on }, page);

  it('sends nothing by itself, cancels and follows as ever, and says so on the badge and in the popup', async () => {
    const { service, steam, world, badges, notifications } = await paired();
    await pause(service);
    expect(badges.at(-1)).toBe('gray II You paused sending');
    await service.poll();
    await service.follow();
    expect(sends(steam)).toBe(0);
    expect(world.cancelled).toEqual([STUB_ORDERS.cancel]);
    expect(world.observations.length).toBeGreaterThan(0);
    expect(notifications.map(({ title }) => title)).not.toContain('Offer not sent');
    const state = await service.handle({ kind: 'popup' }, page);
    const until = new Date(NOW.getTime() + 3_600_000).toISOString();
    expect(state.paired && state.pausedUntil).toBe(until);
  });

  it('a press still sends', async () => {
    const { service, steam } = await paired();
    await pause(service);
    expect(await service.handle({ kind: 'send_offer', orderId }, page)).toMatchObject({
      state: 'sent',
    });
    expect(sends(steam)).toBe(1);
  });

  it('ends by itself with the hour, over a restart of the browser too, and what waited goes at the next poll', async () => {
    const { service, steam, local, advance, restarted, badges } = await paired();
    await pause(service);
    advance(59);
    await service.poll();
    expect(sends(steam)).toBe(0);
    const again = restarted();
    await again.poll();
    expect(sends(steam)).toBe(0);
    advance(1);
    await again.poll();
    expect(sends(steam)).toBe(1);
    expect(local.has('pausedUntil')).toBe(false);
    expect(badges.at(-1)).toMatch(/^gold/);
  });

  it('ended by the seller, it sends at once', async () => {
    const { service, steam, badges } = await paired();
    await pause(service);
    await service.poll();
    await pause(service, false);
    expect(badges.at(-1)).toMatch(/^gold/);
    await expect.poll(() => sends(steam)).toBe(1);
  });

  it('holds back no sale whose time to send ends within half an hour after it', async () => {
    const { service, steam, world, advance } = await paired();
    // 11.7 hours to send: with 89 minutes left the pause would leave it 29.
    advance(11.7 * 60 - 91);
    await pause(service);
    await service.follow();
    expect(sends(steam)).toBe(0);
    advance(2);
    await pause(service);
    await service.follow();
    expect(sends(steam)).toBe(1);
    expect(world.reports.map((report) => report.orderId)).toEqual([orderId]);
  });

  it('leaves a sale its half hour by Steam’s clock, however wrong this computer’s is', async () => {
    // Three quarters of an hour slow, with fifty minutes left: after the pause there would be none.
    const slow = await paired({ clockAheadMinutes: -45 });
    slow.advance(11.7 * 60 - 50);
    await pause(slow.service);
    await slow.service.follow();
    expect(sends(slow.steam)).toBe(1);
    // Eleven hours fast, with all its time left: it waits, and the popup says so of it.
    const fast = await paired({ clockAheadMinutes: 11 * 60 });
    await pause(fast.service);
    await fast.service.follow();
    expect(sends(fast.steam)).toBe(0);
    const state = await fast.service.handle({ kind: 'popup' }, page);
    expect(state.paired && state.waiting).toEqual([orderId]);
  });

  it('is over where the clock is set back, and not for a second’s correction', async () => {
    const { service, steam, badges, setClock } = await paired();
    await pause(service);
    setClock(-1 / 60);
    await service.poll();
    expect(sends(steam)).toBe(0);
    expect(badges.at(-1)).toBe('gray II You paused sending');
    setClock(-5 * 60);
    await service.poll();
    expect(sends(steam)).toBe(1);
    expect(badges.at(-1)).toMatch(/^gold/);
  });

  it('stops an offer on its way until the moment it goes, and says nothing of it; a press waiting there still sends', async () => {
    for (const pressed of [false, true]) {
      const { service, steam, local, notifications } = await paired();
      const waiting: Promise<unknown>[] = [];
      const pausing: Promise<unknown>[] = [];
      steam.whenAsked = (path) => {
        if (path !== '/tradeoffer/new/' || pausing.length > 0) return;
        if (pressed) waiting.push(service.handle({ kind: 'send_offer', orderId }, page));
        pausing.push(pause(service));
      };
      await service.follow();
      await Promise.all(pausing);
      expect(pausing).toHaveLength(1);
      expect(await Promise.all(waiting)).toMatchObject(pressed ? [{ state: 'sent' }] : []);
      expect(sends(steam)).toBe(pressed ? 1 : 0);
      if (pressed) continue;
      expect(local.has('sendRecords')).toBe(false);
      expect(notifications.map(({ title }) => title)).not.toContain('Offer not sent');
      const state = await service.handle({ kind: 'popup' }, page);
      expect(state.paired && state.follow[orderId]?.problem).toBeNull();
      await pause(service, false);
      await expect.poll(() => sends(steam)).toBe(1);
    }
  });

  it('is told with a skin that sells meanwhile, and ends with the connection', async () => {
    const { service, world, notifications, local } = await paired();
    const [first] = world.popup.sales;
    if (first === undefined) throw new Error('fixture');
    await pause(service);
    const sold = { ...first, orderId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d' };
    world.popup = {
      ...world.popup,
      sales: [...world.popup.sales, { ...sold, reference: 'FL-ZZ2345' }],
    };
    await service.poll();
    const until = formatTime(new Date(NOW.getTime() + 3_600_000));
    expect(notifications.find(({ id }) => id === 'sold:FL-ZZ2345')?.message).toBe(
      `Sending is paused until ${until}. You get $470.88.`,
    );
    await service.handle({ kind: 'disconnect' }, page);
    expect(local.has('pausedUntil')).toBe(false);
  });
});

describe('what the browser is asked to tell', () => {
  /** One more sale to send, sold since the last look. */
  function sells({ world }: Pick<Context, 'world'>): void {
    const [first] = world.popup.sales;
    if (first === undefined) throw new Error('fixture');
    const sold = { ...first, orderId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d' };
    const sales = [...world.popup.sales, { ...sold, reference: 'FL-ZZ2345' }];
    world.popup = { ...world.popup, sales };
  }
  const sold = ({ notifications }: Pick<Context, 'notifications'>) =>
    notifications.filter(({ id }) => id === 'sold:FL-ZZ2345').map(({ message }) => message);

  it('says that a sold skin’s offer waits only where Steam in this browser stops it', async () => {
    const context = await paired();
    const { service, world, steam } = context;
    const readiness = { state: 'steps_left' as const, steps: ['steamGuard' as const] };
    world.popup = { ...world.popup, seller: { ...world.popup.seller, readiness } };
    sells(context);
    await service.poll();
    expect(sends(steam)).toBe(1);
    expect(sold(context)).toEqual(['Sending the offer now. You get $470.88.']);

    const stopped = await paired();
    signInAs(stopped.steam, OTHER_STEAM_ID);
    sells(stopped);
    await stopped.service.poll();
    expect(sends(stopped.steam)).toBe(0);
    expect(sold(stopped)).toEqual([
      'The offer waits: open the extension to see why. You get $470.88.',
    ]);
  });

  it('is told once, though the popup opens during a poll, and though an answer comes late', async () => {
    const context = await paired();
    const { service, world } = context;
    world.salesToFollow = [];
    sells(context);
    await Promise.all([service.poll(), service.handle({ kind: 'popup' }, page)]);
    expect(sold(context)).toHaveLength(1);

    const late = await paired();
    late.world.salesToFollow = [];
    let letGo: () => void = () => undefined;
    late.floatline.holds = new Promise((resolve) => {
      letGo = resolve;
    });
    // Asked before the skin sold, and answered after the popup has told of it.
    const before = late.service.poll();
    await worked();
    late.floatline.holds = null;
    sells(late);
    await late.service.handle({ kind: 'popup' }, page);
    letGo();
    await before;
    await late.service.poll();
    expect(sold(late)).toHaveLength(1);
  });

  it('stops nothing where the browser shows no alert: the offer goes out, and what was seen is kept', async () => {
    const context = await paired({ refusesAlerts: true });
    const { service, world, steam, local } = context;
    sells(context);
    await service.poll();
    expect(sends(steam)).toBe(1);
    expect(world.reports.map((report) => report.orderId)).toEqual([STUB_ORDERS.toSend]);
    expect(world.cancelled).toEqual([STUB_ORDERS.cancel]);
    expect(Object.keys(local.get('knownSaleStates') ?? {})).toHaveLength(5);
  });
});

describe('listings that are hidden', () => {
  const hidden = { state: 'ended', since: NOW.toISOString(), hidden: true } as const;
  const told = ({ notifications }: Context) =>
    notifications.filter(({ id }) => id === 'hidden:steam');

  it('are told of once each time, after a minute in which nothing brought them back', async () => {
    const context = await paired();
    const { service, world, steam, advance } = context;
    without(world, 'send', 'cancel_offer');
    // Nobody is signed in to Steam here, so Floatline gets no token to see the sales by.
    steam.signedIn = null;
    world.popup = { ...world.popup, steam: hidden };
    await service.poll();
    expect(told(context)).toEqual([]);
    for (let poll = 0; poll < 3; poll += 1) {
      advance(1);
      await service.poll();
    }
    expect(told(context)).toEqual([
      {
        id: 'hidden:steam',
        title: 'Your listings are hidden',
        message: 'We lost your Steam session. 6 listings are hidden until we reconnect.',
        button: 'Open Steam',
      },
    ]);
    // Back, and lost again.
    const until = new Date(NOW.getTime() + 86_400_000).toISOString();
    world.popup = { ...world.popup, steam: { state: 'read', until } };
    await service.poll();
    world.popup = { ...world.popup, steam: hidden, liveListings: 1 };
    await service.poll();
    expect(told(context)).toHaveLength(1);
    advance(1);
    await service.poll();
    expect(told(context).map(({ title }) => title)).toEqual([
      'Your listings are hidden',
      'Your listing is hidden',
    ]);
  });

  it('are forgotten with a connection that Floatline ends in the middle of a look', async () => {
    const { service, world, secrets, local } = await paired();
    const popup = { ...world.popup, steam: hidden };
    // The token is taken for the popup, and for nothing after it.
    Object.defineProperty(world, 'popup', {
      get: () => {
        world.tokens.clear();
        return popup;
      },
    });
    await service.poll();
    expect(secrets.has('token')).toBe(false);
    expect(local.has('listingsHidden')).toBe(false);
  });

  it('are not told of while buyers still see them, or where there are none', async () => {
    const context = await paired();
    const { service, world, advance } = context;
    without(world, 'send', 'cancel_offer');
    for (const change of [
      { steam: { ...hidden, hidden: false } },
      { steam: hidden, liveListings: 0 },
    ]) {
      world.popup = { ...world.popup, ...change };
      await service.poll();
      advance(5);
      await service.poll();
    }
    expect(told(context)).toEqual([]);
  });
});

describe('the Steam account beside the seller’s name', () => {
  const steamIn = async ({ service }: Awaited<ReturnType<typeof paired>>) => {
    const state = await service.handle({ kind: 'popup' }, page);
    return state.paired && state.steam;
  };

  it('is compared at every opening of the popup, with no sale to follow, and asks Steam nothing', async () => {
    const context = await paired();
    context.world.salesToFollow = [];
    expect(await steamIn(context)).toBe('found');
    signInAs(context.steam, OTHER_STEAM_ID);
    expect(await steamIn(context)).toBe('other_account');
    context.steam.signedIn = null;
    expect(await steamIn(context)).toBe('signed_out');
    signInAs(context.steam, context.world.sellerSteamId);
    expect(await steamIn(context)).toBe('found');
    expect(context.steam.requests).toEqual([]);
  });

  it('is told over what the last follow found: another account since is said at once', async () => {
    const context = await paired();
    await context.service.follow();
    expect(await steamIn(context)).toBe('found');
    signInAs(context.steam, OTHER_STEAM_ID);
    expect(await steamIn(context)).toBe('other_account');
  });

  it('keeps a session that ended said as ended, though the account is the seller’s', async () => {
    const context = await paired();
    endSession(context.steam, 'https://login.steampowered.com');
    await context.service.follow();
    expect(await steamIn(context)).toBe('ended');
  });

  it('keeps “signed out” said by the last look, whatever cookie came since, until the next one', async () => {
    const context = await paired();
    context.steam.signedIn = null;
    await context.service.follow();
    signInAs(context.steam, context.world.sellerSteamId);
    expect(await steamIn(context)).toBe('signed_out');
    await context.service.follow();
    expect(await steamIn(context)).toBe('found');
  });

  it('with no one signed in, uses no code and leaves the browser that sends alone', async () => {
    const steam = createFakeSteam(NOW);
    steam.signedIn = null;
    const { service, world, secrets } = setup({ steam });
    world.tokens.add('the browser that sends now');
    const outcome = await service.handle(
      { kind: 'pair', code: STUB_PAIRING_CODE, replace: false },
      page,
    );
    expect(outcome).toMatchObject({ paired: false, reason: 'steam_signed_out' });
    expect(outcome.paired ? '' : outcome.problem.message).toContain(
      'Steam is signed out in this browser. Sign in with the account you use on Floatline',
    );
    // Neither Floatline nor Steam was asked anything.
    expect(world.requests).toEqual([]);
    expect(steam.requests).toEqual([]);
    expect(world.pairingCodes.has(STUB_PAIRING_CODE)).toBe(true);
    expect([...world.tokens]).toEqual(['the browser that sends now']);
    expect(secrets.has('token')).toBe(false);
  });

  it('must be the seller’s to pair: another is refused by name, and nothing changes', async () => {
    const steam = createFakeSteam(NOW);
    signInAs(steam, OTHER_STEAM_ID);
    const { service, world, secrets } = setup({ steam });
    const pair = () =>
      service.handle({ kind: 'pair', code: STUB_PAIRING_CODE, replace: false }, page);
    expect(await pair()).toEqual({
      paired: false,
      reason: 'steam_account_mismatch',
      problem: {
        message:
          'Steam in this browser is another account. Sign in to Steam as Player One, then connect again.',
        retry: false,
      },
    });
    expect(secrets.has('token')).toBe(false);
    expect(steam.requests).toEqual([]);
    // The same code pairs once Steam is theirs.
    signInAs(steam, world.sellerSteamId);
    expect((await pair()).paired).toBe(true);
  });
});

describe('cancelling', () => {
  it('cancels the offer the sale names at Steam, then reports it', async () => {
    const { service, steam, world } = await paired();
    const outcome = await service.handle(
      { kind: 'cancel_offer', orderId: STUB_ORDERS.cancel },
      page,
    );
    expect(outcome).toMatchObject({ state: 'cancelled', report: { state: 'reported' } });
    const post = steam.requests.find((request) => request.path.endsWith('/cancel'));
    expect(post?.path).toBe('/tradeoffer/7300000002/cancel');
    expect(new URLSearchParams(post?.body ?? '').get('sessionid')).toBe(FAKE_SESSION_ID);
    expect(world.cancelled).toEqual([STUB_ORDERS.cancel]);
  });

  it('cancels nothing for a sale not told to cancel, and reports nothing when Steam refuses', async () => {
    const steam = createFakeSteam(NOW);
    steam.cancel = 'refuse';
    const { service, world } = await paired({ steam });
    expect(
      await service.handle({ kind: 'cancel_offer', orderId: STUB_ORDERS.sent }, page),
    ).toMatchObject({ state: 'not_cancelled', reason: 'not_to_cancel' });
    expect(
      await service.handle({ kind: 'cancel_offer', orderId: STUB_ORDERS.cancel }, page),
    ).toMatchObject({ state: 'not_cancelled', reason: 'steam_refused', fallback: 'sent_offers' });
    expect(world.cancelled).toEqual([]);
  });
});

describe('a session the extension cannot read', () => {
  it('sends and follows nothing, and the popup and the seller’s Send say so', async () => {
    const steam = createFakeSteam(NOW);
    steam.tokenAt.clear();
    const { service, world } = await paired({ steam });
    await service.follow();
    expect(world.observations).toEqual([]);
    const state = await service.handle({ kind: 'popup' }, page);
    expect(state.paired && state.steam).toBe('unreadable');
    expect(
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({
      state: 'not_sent',
      reason: 'steam_unreadable',
      fallback: 'trade_offer_page',
    });
    expect(
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, site),
    ).toMatchObject({ state: 'not_sent' });
    expect(sends(steam)).toBe(0);
  });

  it('when Steam’s API stops taking the token, looks once more, in every place, in the same piece of work', async () => {
    const steam = createFakeSteam(NOW);
    const { service, world } = await paired({ steam });
    without(world, 'send', 'cancel_offer');
    await service.follow();
    expect(world.observations).toHaveLength(1);
    // The cookie goes stale; another page has the token Steam takes.
    steam.staleTokens.set('cookie', fakeToken(steam.signedIn ?? '', { jti: 'stale' }));
    steam.tokenAt.add('trade_history');
    await service.follow();
    expect(steam.refusals).toBe(1);
    expect(world.observations).toHaveLength(2);
    // The place that worked is remembered: nothing is refused the next time.
    await service.follow();
    expect(steam.refusals).toBe(1);
    // No place has one Steam takes: two refusals at most, no report, and Steam is to be opened.
    steam.tokenAt.delete('trade_history');
    await service.follow();
    expect(steam.refusals).toBe(2);
    expect(world.observations).toHaveLength(3);
    const state = await service.handle({ kind: 'popup' }, page);
    expect(state.paired && state.steam).toBe('ended');
  });
});

describe('the toolbar’s badge', () => {
  it('counts the offers to send and to confirm, in gold, and says nothing when there are none', async () => {
    const { service, world, steam, badges } = await paired();
    await service.poll();
    // One to send, and one that Steam waits for the seller to confirm.
    expect(badges.at(-1)).toBe('gold 2 2 offers to send or confirm');
    // Confirmed on the phone: with the buyer now.
    const sent = world.popup.sales.filter((sale) => sale.orderId === STUB_ORDERS.sent);
    const offer = steam.offers.find((one) => one.tradeofferid === '7300000001');
    if (offer === undefined) throw new Error('fixture');
    offer.trade_offer_state = 2;
    world.popup = { ...world.popup, sales: sent };
    await service.follow();
    await service.poll();
    expect(badges.at(-1)).toBe('');
  });

  it('is a coral mark for whatever stands in the way of the sales, and says what', async () => {
    const { service, world, steam, badges } = await paired();
    signInAs(steam, OTHER_STEAM_ID);
    await service.poll();
    expect(badges.at(-1)).toBe('coral ! Another Steam account');
    signInAs(steam, STUB_SELLER_STEAM_ID);
    const readiness = { state: 'steps_left' as const, steps: ['steamGuard' as const] };
    world.popup = { ...world.popup, seller: { ...world.popup.seller, readiness } };
    await service.poll();
    expect(badges.at(-1)).toBe('coral ! Steam Guard needed');
    // With nothing for sale and nothing sold, nothing stands in the way of anything.
    world.popup = { ...world.popup, sales: [], liveListings: 0 };
    await service.poll();
    expect(badges.at(-1)).toBe('');
  });

  it('waits with it while Steam’s own page is open to renew the session, which the popup says', async () => {
    const steam = createFakeSteam(NOW);
    const { service, world, badges, advance } = await paired({ steam, behind: 77 });
    without(world, 'send', 'cancel_offer');
    const since = NOW.toISOString();
    world.popup = { ...world.popup, steam: { state: 'ended', since, hidden: false } };
    steam.signedIn = null;
    await service.follow();
    await service.poll();
    expect(badges.at(-1)).toBe('gold 2 2 offers to send or confirm');
    const during = await service.handle({ kind: 'popup' }, page);
    expect(during.paired && [during.steam, during.renewing]).toEqual(['signed_out', true]);
    advance(1);
    await service.poll();
    expect(badges.at(-1)).toBe('coral ! Open Steam');
    const after = await service.handle({ kind: 'popup' }, page);
    expect(after.paired && after.renewing).toBe(false);
  });
});

describe('an ended Steam session', () => {
  const SIGN_IN = 'https://login.steampowered.example';

  it('is said, on the badge too, with Steam’s own page to open; once Steam has renewed its cookie there, all goes on', async () => {
    const steam = createFakeSteam(NOW);
    const { service, world, badges, tabs } = await paired({ steam });
    without(world, 'send', 'cancel_offer');
    endSession(steam, SIGN_IN);
    await service.follow();
    const state = await service.handle({ kind: 'popup' }, page);
    expect(state.paired && state.steam).toBe('ended');
    expect(badges.at(-1)).toBe('coral ! Open Steam');
    expect(world.observations).toEqual([]);

    await service.handle({ kind: 'open_steam' }, page);
    expect(tabs).toEqual(['https://steamcommunity.com/login/home/?goto=my%2Ftradeoffers']);
    // Steam renewed its cookie in the tab.
    steam.staleTokens.clear();
    steam.endedAt = null;
    await service.steamSignedIn();
    expect(world.observations).toHaveLength(1);
    expect(badges.at(-1)).not.toContain('Open Steam');
    // With nothing in the way, a cookie renewed is nothing to it.
    const after = steam.requests.length;
    await service.steamSignedIn();
    expect(steam.requests).toHaveLength(after);
  });

  it('stops a send without a word of Steam not answering, and the site is told to go to Steam', async () => {
    const steam = createFakeSteam(NOW);
    const { service } = await paired({ steam });
    endSession(steam, SIGN_IN);
    expect(
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({
      state: 'not_sent',
      reason: 'steam_ended',
      problem: { message: 'Your Steam session ended. Nothing was sent.' },
      fallback: null,
    });
    expect(sends(steam)).toBe(0);
  });

  it('is Steam’s word, not this computer’s clock: a clock two days fast sends as ever', async () => {
    const steam = createFakeSteam(NOW);
    steam.accessToken = fakeToken(steam.signedIn ?? '', {
      exp: Math.floor(NOW.getTime() / 1000) + 3_600,
    });
    const { service } = await paired({ steam, clockAheadMinutes: 2 * 24 * 60 });
    expect(
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({ state: 'sent' });
  });

  it('with an offer to cancel, says the offer is still open', async () => {
    const steam = createFakeSteam(NOW);
    const { service } = await paired({ steam });
    steam.tokenAt.clear();
    const outcome = await service.handle(
      { kind: 'cancel_offer', orderId: STUB_ORDERS.cancel },
      page,
    );
    expect(outcome).toMatchObject({
      state: 'not_cancelled',
      reason: 'steam_unreadable',
      problem: { message: 'Cannot read your Steam session. The offer is still open.' },
    });
  });
});

describe('an earlier attempt whose end is not known, with the sent offers unread', () => {
  for (const [what, spoil] of [
    [
      'the session cannot be read',
      (steam: FakeSteamWorld) => {
        steam.tokenAt.clear();
      },
    ],
    [
      'the session has ended',
      (steam: FakeSteamWorld) => {
        endSession(steam, 'https://login.steampowered.example');
      },
    ],
  ] as const) {
    it(`never leads to an offer made by hand while ${what}`, async () => {
      const steam = createFakeSteam(NOW);
      steam.send = 'lose';
      const { service, advance, tabs } = await paired({ steam });
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
      spoil(steam);
      advance(5);
      const again = await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
      expect(again).toMatchObject({ state: 'not_sent', fallback: 'sent_offers' });
      const said = again.state === 'not_sent' ? again.problem.message : '';
      expect(said).toContain('An offer for this sale may be out already.');
      expect(said).not.toContain('Nothing was sent');
      // Nor by asking the worker for Steam's page directly, as a popup drawn earlier could.
      expect(
        await service.handle({ kind: 'open_sale', orderId: STUB_ORDERS.toSend }, page),
      ).toMatchObject({ opened: false, fallback: 'sent_offers' });
      expect(tabs).toEqual([]);
      expect(sends(steam)).toBe(1);
    });
  }

  it('leads there again once the sent offers show there is none', async () => {
    const steam = createFakeSteam(NOW);
    steam.send = 'lose';
    const { service, advance, tabs } = await paired({ steam });
    await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    // Steam made nothing after all.
    steam.offers = steam.offers.filter((offer) => offer.tradeofferid !== '7300000100');
    expect(
      await service.handle({ kind: 'open_sale', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({ opened: false });
    advance(5);
    expect(
      await service.handle({ kind: 'open_sale', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({ opened: true });
    expect(tabs).toHaveLength(1);
  });
});

describe('an answer of Steam’s that does not rule the offer out', () => {
  it('keeps the sale from being sent by hand anywhere: the popup, the site, Steam’s own page', async () => {
    const steam = createFakeSteam(NOW);
    steam.send = 'made_with_error';
    const { service, local, advance } = await paired({ steam });
    const outcome = await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    expect(outcome).toMatchObject({
      state: 'not_sent',
      reason: 'steam_unknown',
      fallback: 'sent_offers',
    });
    const said = outcome.state === 'not_sent' ? outcome.problem.message : '';
    // Steam's words, and what they leave open.
    expect(said).toContain('Please try again later. (16)');
    expect(said).toContain('An offer for this sale may be out already.');
    expect(JSON.stringify(local.get('sendRecords'))).toContain('"outcome":"unknown"');
    expect(sendAnswerToSite(outcome)).toEqual({
      type: 'floatline/offer-failed',
      reason: 'already_sending',
    });
    const opened = await service.handle({ kind: 'open_sale', orderId: STUB_ORDERS.toSend }, page);
    expect(opened).toMatchObject({ opened: false, fallback: 'sent_offers' });
    // The site's own link to the buyer leads here: the panel is told, and prepares nothing.
    const onSteam = await service.handle(
      { kind: 'trade_page_sale', pageUrl: STUB_TRADE_URL },
      { from: 'steam_page', tabId: 9, url: STUB_TRADE_URL },
    );
    expect(onSteam.sale?.orderId).toBe(STUB_ORDERS.toSend);
    expect(onSteam.notNow?.message).toContain('may be out already');
    // The next press finds the offer Steam made, and reports it: one offer in all.
    advance(3);
    expect(
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({ state: 'sent', already: true, tradeOfferId: '7300000100' });
    expect(sends(steam)).toBe(1);
  });

  it('where Steam made none, the next press after two minutes sends it', async () => {
    const steam = createFakeSteam(NOW);
    steam.send = 'error';
    const { service, advance } = await paired({ steam });
    await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    steam.send = 'ok';
    advance(3);
    expect(
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({ state: 'sent', already: false });
  });

  for (const [status, words, out] of [
    [401, null, true],
    [403, null, true],
    [
      500,
      'You have sent too many trade offers, or have too many outstanding trade offers with X.',
      true,
    ],
    [500, 'There was an error sending your trade offer.  Please try again later. (16)', false],
    [500, 'There was an error sending your trade offer.  Please try again later. (26)', false],
    [500, 'Too many requests', false],
    // The buyer's name is in Steam's sentence, and is whatever the buyer likes.
    [500, 'There was an error sending to You have sent too many trade offers. (16)', false],
    [200, null, false],
    [429, null, false],
    [502, null, false],
  ] as const) {
    it(`${String(status)} ${words ?? 'without words'}: ${out ? 'ruled out' : 'may be out'}`, () => {
      expect(rulesOfferOut(status, words)).toBe(out);
    });
  }
});

describe('the roads to an offer by hand', () => {
  it('are closed after a lost answer also when Floatline cannot be reached', async () => {
    const steam = createFakeSteam(NOW);
    steam.send = 'lose';
    const { service, floatline } = await paired({ steam });
    await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    floatline.reachable = false;
    const again = await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    expect(again).toMatchObject({ state: 'not_sent', fallback: 'sent_offers' });
    expect(sendAnswerToSite(again)).toMatchObject({ reason: 'already_sending' });
  });

  it('are closed while this very sale is being sent', async () => {
    const steam = createFakeSteam(NOW);
    const { service, tabs } = await paired({ steam });
    let letGo: () => void = () => undefined;
    steam.holdSend = new Promise((resolve) => {
      letGo = resolve;
    });
    const sending = service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    await expect.poll(() => sends(steam)).toBe(1);
    expect(
      await service.handle({ kind: 'open_sale', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({
      opened: false,
      problem: { message: 'This offer is being sent right now.' },
    });
    expect(tabs).toEqual([]);
    letGo();
    expect(await sending).toMatchObject({ state: 'sent' });
  });

  it('are open for a sale no one has tried to send: the panel gets it as ever', async () => {
    const { service } = await paired();
    expect(
      await service.handle(
        { kind: 'trade_page_sale', pageUrl: STUB_TRADE_URL },
        { from: 'steam_page', tabId: 9, url: STUB_TRADE_URL },
      ),
    ).toMatchObject({ sale: { orderId: STUB_ORDERS.toSend }, notNow: null });
  });
});

const onSteam: Sender = { from: 'steam_page', tabId: 9, url: STUB_TRADE_URL };
type Context = Awaited<ReturnType<typeof paired>>;

async function started({ service }: Context): Promise<string> {
  const answer = await service.handle(
    { kind: 'by_hand_start', orderId: STUB_ORDERS.toSend },
    onSteam,
  );
  if (answer.state !== 'go') throw new Error(answer.problem.message);
  return answer.startedAt;
}

/** Whether each road to a new offer by hand is open: the popup's, the site's, Steam's page. */
async function roads({ service }: Context) {
  const orderId = STUB_ORDERS.toSend;
  const popup = await service.handle({ kind: 'open_sale', orderId }, page);
  const onSite = await service.handle({ kind: 'by_hand_allowed', orderId }, site);
  const panel = await service.handle({ kind: 'trade_page_sale', pageUrl: STUB_TRADE_URL }, onSteam);
  return [popup.opened, onSite.allowed, panel.notNow === null];
}

async function followed({ service }: Context) {
  const state = await service.handle({ kind: 'popup' }, page);
  return state.paired ? state.follow[STUB_ORDERS.toSend] : undefined;
}

describe('a send on Steam’s own page', () => {
  it('whose end is not known closes every road, and the popup and the next follow say why', async () => {
    const context = await paired();
    const startedAt = await started(context);
    await context.service.handle(
      { kind: 'by_hand_end', orderId: STUB_ORDERS.toSend, startedAt, end: { state: 'unknown' } },
      onSteam,
    );
    const mayBeOut = {
      problem: { message: 'An offer for this sale may be out already. Look at your sent offers.' },
      fallback: 'sent_offers',
    };
    expect(await followed(context)).toMatchObject(mayBeOut);
    expect(await roads(context)).toEqual([false, false, false]);
    await context.service.follow();
    expect(await followed(context)).toMatchObject(mayBeOut);
    const sent = await context.service.handle(
      { kind: 'send_offer', orderId: STUB_ORDERS.toSend },
      site,
    );
    expect(sendAnswerToSite(sent)).toMatchObject({ reason: 'already_sending' });
    expect(sends(context.steam)).toBe(0);
  });

  it('that the page never spoke of again (closed, or gone) counts the same', async () => {
    const context = await paired();
    await started(context);
    expect(await roads(context)).toEqual([false, false, false]);
    await context.service.follow();
    expect(await followed(context)).toMatchObject({ fallback: 'sent_offers' });
    // Nor does the worker send one of its own, however long after.
    context.advance(30);
    await context.service.follow();
    expect(sends(context.steam)).toBe(0);
  });

  it('that Steam’s answer ruled out leaves every road open, whatever the popup said before', async () => {
    const context = await paired();
    context.steam.send = 'error';
    await context.service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    expect(await followed(context)).toMatchObject({ fallback: 'sent_offers' });
    context.advance(3);
    const startedAt = await started(context);
    await context.service.handle(
      { kind: 'by_hand_end', orderId: STUB_ORDERS.toSend, startedAt, end: { state: 'none_made' } },
      onSteam,
    );
    expect(await roads(context)).toEqual([true, true, true]);
    expect(await followed(context)).toMatchObject({ problem: null, fallback: null });
    await started(context);
  });

  it('that went out is known by its number: no other is sent for the sale', async () => {
    const context = await paired();
    const startedAt = await started(context);
    await context.service.handle(
      {
        kind: 'by_hand_end',
        orderId: STUB_ORDERS.toSend,
        startedAt,
        end: { state: 'sent', tradeOfferId: '7300000555' },
      },
      onSteam,
    );
    context.advance(10);
    expect(
      await context.service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({ state: 'not_sent', reason: 'already_sent' });
    expect(sends(context.steam)).toBe(0);
  });

  it('is asked for again right before it goes: not once the worker has sent the offer', async () => {
    const { service, steam } = await paired();
    const orderId = STUB_ORDERS.toSend;
    // The page was open before, and was told then that nothing stands in the way.
    expect(
      await service.handle({ kind: 'trade_page_sale', pageUrl: STUB_TRADE_URL }, onSteam),
    ).toMatchObject({ notNow: null });
    await service.handle({ kind: 'send_offer', orderId }, page);
    expect(await service.handle({ kind: 'by_hand_start', orderId }, onSteam)).toMatchObject({
      state: 'not_now',
      fallback: 'sent_offers',
    });
    expect(sends(steam)).toBe(1);
  });

  it('of two pressed at the same moment, in the popup and on Steam’s page, one goes', async () => {
    for (const byHandFirst of [true, false]) {
      const { service, steam } = await paired();
      const orderId = STUB_ORDERS.toSend;
      const byHand = () => service.handle({ kind: 'by_hand_start', orderId }, onSteam);
      const byWorker = () => service.handle({ kind: 'send_offer', orderId }, page);
      const [one, other] = byHandFirst
        ? await Promise.all([byHand(), byWorker()])
        : (await Promise.all([byWorker(), byHand()])).reverse();
      const went = [one, other].filter(
        (answer) => answer?.state === 'go' || answer?.state === 'sent',
      );
      expect(went).toHaveLength(1);
      expect(sends(steam)).toBe(went[0]?.state === 'sent' ? 1 : 0);
    }
  });

  it('may go only from the sale’s own page of Steam’s, and only while Floatline waits for it', async () => {
    const { service, world, local } = await paired();
    const orderId = STUB_ORDERS.toSend;
    for (const sender of [
      {
        ...onSteam,
        url: 'https://steamcommunity.com/tradeoffer/new/?partner=4294500010&token=Zz9Yy8Xx',
      },
      { ...onSteam, url: STUB_TRADE_URL.replace('/tradeoffer/new/', '/id/someone/') },
      page,
    ]) {
      expect(await service.handle({ kind: 'by_hand_start', orderId }, sender)).toMatchObject({
        state: 'not_now',
        fallback: null,
      });
    }
    await expect(service.handle({ kind: 'by_hand_start', orderId }, site)).rejects.toThrow();
    world.salesToSend = world.salesToSend.filter((sale) => sale.orderId !== orderId);
    const over = await service.handle({ kind: 'by_hand_start', orderId }, onSteam);
    expect(over.state === 'not_now' && over.problem.message).toContain('no longer waiting');
    expect(local.get('sendRecords')).toBeUndefined();
  });

  it('ending late says nothing of a newer attempt', async () => {
    const context = await paired();
    const startedAt = await started(context);
    // Long after, with no offer among the sent ones, the seller sends from the popup.
    context.advance(5);
    context.steam.send = 'error';
    await context.service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    expect(sends(context.steam)).toBe(1);
    await context.service.handle(
      { kind: 'by_hand_end', orderId: STUB_ORDERS.toSend, startedAt, end: { state: 'none_made' } },
      onSteam,
    );
    expect(await roads(context)).toEqual([false, false, false]);
  });
});

/** A try on Steam's own page, for which Steam did or did not make an offer, and whose end no one knows. */
async function tryWithNoKnownEnd(context: Context): Promise<void> {
  const startedAt = await started(context);
  await context.service.handle(
    { kind: 'by_hand_end', orderId: STUB_ORDERS.toSend, startedAt, end: { state: 'unknown' } },
    onSteam,
  );
}

describe('an offer Steam made for a try whose end was not known', () => {
  const MAY_BE_OUT_ROADS = [false, false, false];

  /** Steam answered the send with an error and made the offer, which now stands at `state`. */
  async function made(state: number) {
    const steam = createFakeSteam(NOW);
    steam.send = 'made_with_error';
    const context = await paired({ steam });
    await context.service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    const offer = steam.offers.find((entry) => entry.tradeofferid === '7300000100');
    if (offer === undefined) throw new Error('fixture');
    offer.trade_offer_state = state;
    steam.send = 'ok';
    return { ...context, steam };
  }

  for (const [state, how] of [
    [1, 'invalid'],
    [4, 'countered'],
    [5, 'expired'],
    [6, 'canceled'],
    [7, 'declined'],
    [8, 'its items gone'],
    [10, 'canceled by the second factor'],
  ] as const) {
    it(`and that ended (${how}) settles it: the sale may be sent again by every road`, async () => {
      const context = await made(state);
      // Steam may still be making another for two minutes.
      expect(await roads(context)).toEqual(MAY_BE_OUT_ROADS);
      context.advance(3);
      expect(await roads(context)).toEqual([true, true, true]);
      await context.service.follow();
      expect(await followed(context)).toMatchObject({
        problem: { message: 'The last offer ended. Send again.' },
        fallback: 'trade_offer_page',
      });
      expect(
        await context.service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
      ).toMatchObject({ state: 'sent', already: false, tradeOfferId: '7300000101' });
    });
  }

  for (const [state, how] of [
    [2, 'open'],
    [9, 'waiting for the seller’s confirmation'],
    [3, 'accepted'],
    [11, 'held by Steam'],
  ] as const) {
    it(`and that stands (${how}) holds every road, however long after`, async () => {
      const context = await made(state);
      for (const minutes of [3, 57, 540]) {
        context.advance(minutes);
        expect(await roads(context)).toEqual(MAY_BE_OUT_ROADS);
      }
      await context.service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
      expect(sends(context.steam)).toBe(1);
    });
  }

  it('settles nothing when it ended before the try: Steam’s own answer to the try decides', async () => {
    const context = await made(7);
    context.advance(3);
    context.steam.send = 'made_with_error';
    await context.service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    context.advance(3);
    // The first was declined; the second is open.
    expect(await roads(context)).toEqual(MAY_BE_OUT_ROADS);
  });
});

describe('a try with no known end, where Steam cannot be read', () => {
  const orderId = STUB_ORDERS.toSend;

  /** What keeps the worker from the sent offers for good, and what is left for the seller to try. */
  const CANNOT_READ: Readonly<
    Record<string, { spoil: (steam: FakeSteamWorld) => void; openSteamFirst: boolean }>
  > = {
    'Steam moved its token': {
      spoil: (steam) => {
        steam.tokenAt.clear();
      },
      openSteamFirst: false,
    },
    'Steam’s API refuses every token': {
      spoil: (steam) => (steam.apiRefuses = 403),
      openSteamFirst: true,
    },
    'the read of the sent offers is gone': {
      spoil: (steam) => (steam.offersAnswer = 404),
      openSteamFirst: false,
    },
    'Steam answers the read with a failure of its own, and an empty list': {
      spoil: (steam) => (steam.offersFailWith = 15),
      openSteamFirst: false,
    },
    'Steam’s pages answer and its API does not': {
      spoil: (steam) => steam.drops.push(...Array<string>(50).fill(OFFERS_READ)),
      openSteamFirst: false,
    },
  };
  const OFFERS_READ = '/IEconService/GetTradeOffers/v1/';

  /** Steam has moved its token out of every place this version knows. */
  async function unreadable(spoil = CANNOT_READ['Steam moved its token']?.spoil) {
    const steam = createFakeSteam(NOW);
    spoil?.(steam);
    const context = await paired({ steam });
    await tryWithNoKnownEnd(context);
    return { ...context, steam };
  }

  async function asked({ service }: Pick<Context, 'service'>): Promise<readonly string[]> {
    // As the popup does when it opens: what Steam shows now, then the state.
    await service.follow();
    const state = await service.handle({ kind: 'popup' }, page);
    return state.paired ? state.askSeller : [];
  }

  for (const [what, { spoil, openSteamFirst }] of Object.entries(CANNOT_READ)) {
    it(`is the seller’s to settle when ${what}${openSteamFirst ? ', once Open Steam did not mend it' : ''}`, async () => {
      const context = await unreadable(spoil);
      context.advance(3);
      if (openSteamFirst) {
        expect(await asked(context)).toEqual([]);
        await context.service.handle({ kind: 'open_steam' }, page);
        // Its page is still loading.
        context.advance(10 / 60);
        expect(await asked(context)).toEqual([]);
        context.advance(1);
      }
      expect(await asked(context)).toEqual([orderId]);
      expect(await roads(context)).toEqual([false, false, false]);
      context.tabs.length = 0;
      expect(await context.service.handle({ kind: 'none_there', orderId }, page)).toMatchObject({
        opened: true,
      });
      expect(context.tabs).toEqual([STUB_TRADE_URL]);
      expect(await roads(context)).toEqual([true, true, true]);
      // The popup, too, leads there again, should that page be closed.
      expect(await context.service.handle({ kind: 'send_offer', orderId }, page)).toMatchObject({
        fallback: 'trade_offer_page',
      });
    });
  }

  it('is settled by the seller’s own word that none is there, once Steam has had its two minutes', async () => {
    const context = await unreadable();
    expect(await asked(context)).toEqual([]);
    context.advance(3);
    expect(await asked(context)).toEqual([orderId]);
    expect(await roads(context)).toEqual([false, false, false]);
    context.tabs.length = 0;
    expect(await context.service.handle({ kind: 'none_there', orderId }, page)).toEqual({
      opened: true,
      problem: null,
      fallback: null,
    });
    expect(context.tabs).toEqual([STUB_TRADE_URL]);
    expect(await roads(context)).toEqual([true, true, true]);
    expect(await asked(context)).toEqual([]);
    expect(await followed(context)).toMatchObject({ problem: null, fallback: null });
    // The word was for that try alone.
    await tryWithNoKnownEnd(context);
    expect(await roads(context)).toEqual([false, false, false]);
    expect(await asked(context)).toEqual([]);
  });

  it('is not the seller’s to settle while the extension can read, or could after a sign-in', async () => {
    const readable = await paired();
    await tryWithNoKnownEnd(readable);
    const signedOut = await unreadable();
    signedOut.steam.signedIn = null;
    const another = await unreadable();
    signInAs(another.steam, OTHER_STEAM_ID);
    for (const context of [readable, signedOut, another]) {
      context.advance(3);
      await context.service.handle({ kind: 'open_steam' }, page);
      context.advance(3);
      expect(await asked(context)).toEqual([]);
    }
  });

  it('an ended session is Open Steam’s to mend each time it ends, not only the first', async () => {
    const context = await unreadable((steam) => (steam.apiRefuses = 403));
    await context.service.handle({ kind: 'open_steam' }, page);
    // It did mend it. A day later it ends once more.
    context.steam.apiRefuses = null;
    context.advance(1);
    await context.service.follow();
    context.steam.apiRefuses = 403;
    context.advance(600);
    expect(await asked(context)).toEqual([]);
  });

  it('nor for an offer Steam took', async () => {
    const context = await paired();
    await context.service.handle({ kind: 'send_offer', orderId }, page);
    context.steam.tokenAt.clear();
    context.advance(3);
    expect(await asked(context)).toEqual([]);
    const answer = await context.service.handle({ kind: 'none_there', orderId }, page);
    expect(answer.opened).toBe(false);
  });

  it('what a read settled stays settled when Steam cannot be read later, also when the follow broke off', async () => {
    const context = await paired();
    await tryWithNoKnownEnd(context);
    context.advance(3);
    context.steam.drops.push('/IEconService/GetTradeHistory/v1/');
    await context.service.follow();
    context.steam.tokenAt.clear();
    for (const minutes of [3, 600]) {
      context.advance(minutes);
      expect(await roads(context)).toEqual([true, true, true]);
    }
    expect(await asked(context)).toEqual([]);
  });

  it('a read too early to settle it leaves it the seller’s to settle', async () => {
    const context = await paired();
    await tryWithNoKnownEnd(context);
    context.advance(1);
    await context.service.follow();
    context.steam.tokenAt.clear();
    context.advance(2);
    expect(await roads(context)).toEqual([false, false, false]);
    expect(await asked(context)).toEqual([orderId]);
  });

  it('what a read settled is open again to a later read: an offer Steam listed late holds the sale', async () => {
    const steam = createFakeSteam(NOW);
    steam.send = 'made_with_error';
    const context = await paired({ steam });
    await context.service.handle({ kind: 'send_offer', orderId }, page);
    const late = steam.offers.filter((offer) => offer.tradeofferid === '7300000100');
    steam.offers = steam.offers.filter((offer) => !late.includes(offer));
    context.advance(3);
    expect(await roads(context)).toEqual([true, true, true]);
    steam.offers.push(...late);
    expect(await roads(context)).toEqual([false, false, false]);
    steam.tokenAt.clear();
    expect(await roads(context)).toEqual([false, false, false]);
  });

  it('no look, no word: Floatline out of reach does not spare the worker its own look at Steam', async () => {
    const steam = createFakeSteam(NOW);
    steam.send = 'made_with_error';
    const pressed = async (meanwhile: (context: Context) => void) => {
      const context = await paired({ steam: { ...steam, offers: [...steam.offers] } });
      await context.service.handle({ kind: 'send_offer', orderId }, page);
      context.steam.tokenAt = new Set();
      context.advance(3);
      expect(await asked(context)).toEqual([orderId]);
      context.floatline.reachable = false;
      meanwhile(context);
      await context.service.handle({ kind: 'none_there', orderId }, page);
      return JSON.stringify(context.local.get('sendRecords')).includes('"settled":true');
    };
    // It still cannot read them: the word stands.
    expect(await pressed(() => undefined)).toBe(true);
    // It can again, and the offer is there.
    expect(await pressed(({ steam: world }) => world.tokenAt.add('cookie'))).toBe(false);
    // The browser was restarted, and nothing says what to look for.
    expect(
      await pressed(({ session }) => {
        session.clear();
      }),
    ).toBe(false);
    // Nothing answers at all, Steam no more than Floatline.
    expect(
      await pressed(({ steam: world }) => {
        world.tokenAt.add('cookie');
        world.drops.push('/IEconService/GetTradeOffers/v1/', '/', '/');
        world.drops.push('/');
      }),
    ).toBe(false);
  });

  it('the word gives way to what the extension reads: when it is said, and after', async () => {
    for (const when of ['before', 'after'] as const) {
      const steam = createFakeSteam(NOW);
      steam.send = 'made_with_error';
      const context = await paired({ steam });
      await context.service.handle({ kind: 'send_offer', orderId }, page);
      steam.tokenAt.clear();
      context.advance(3);
      expect(await asked(context)).toEqual([orderId]);
      // The seller is wrong: Steam made the offer. And the extension can read again.
      if (when === 'before') steam.tokenAt.add('cookie');
      const answer = await context.service.handle({ kind: 'none_there', orderId }, page);
      expect(answer.opened).toBe(when === 'after');
      steam.tokenAt.add('cookie');
      expect(await roads(context)).toEqual([false, false, false]);
    }
  });

  it('is asked of the seller in the extension alone: no page of Steam’s and not the site may say it', async () => {
    const { service } = await unreadable();
    for (const sender of [onSteam, site]) {
      await expect(service.handle({ kind: 'none_there', orderId }, sender)).rejects.toThrow();
    }
  });
});

describe('Steam refusing again and again for a reason of its own', () => {
  async function refused() {
    const steam = createFakeSteam(NOW);
    steam.send = 'error';
    const context = await paired({ steam });
    await context.service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    const shown = async () => {
      await context.service.follow();
      const state = await context.service.handle({ kind: 'popup' }, page);
      return state.paired ? state.follow[STUB_ORDERS.toSend] : undefined;
    };
    return { ...context, steam, shown };
  }

  it('leads to Steam’s own page once the sent offers were read and hold none', async () => {
    const { service, advance, tabs, shown } = await refused();
    // Within the two minutes Steam may still be making it, and its words stay in view.
    const atFirst = await shown();
    expect(atFirst?.fallback).toBe('sent_offers');
    expect(atFirst?.problem?.message).toContain('(16)');
    advance(3);
    expect(await shown()).toMatchObject({
      problem: { message: 'The last try made no offer. Try again.', retry: true },
      fallback: 'trade_offer_page',
    });
    await service.handle({ kind: 'open_sale', orderId: STUB_ORDERS.toSend }, page);
    expect(tabs).toEqual([STUB_TRADE_URL]);
    // Refused once more, it is unknown once more.
    await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    expect(await shown()).toMatchObject({ fallback: 'sent_offers' });
  });

  it('never while Steam lists an offer made since that the buyer took', async () => {
    const { steam, advance, shown } = await refused();
    const [another] = steam.offers;
    const given = another?.items_to_give?.[0];
    if (another === undefined || given === undefined) throw new Error('fixture');
    const made = Math.floor(NOW.getTime() / 1000) + 1;
    steam.offers.push({
      ...{ ...another, tradeofferid: '7300000300', message: '', trade_offer_state: 3 },
      ...{ items_to_give: [{ ...given, assetid: '41000000017' }] },
      ...{ time_created: made, time_updated: made },
    });
    advance(3);
    expect(await shown()).toMatchObject({ fallback: 'sent_offers' });
  });

  it('nor while the sent offers cannot be read', async () => {
    const { steam, advance, shown } = await refused();
    steam.tokenAt.clear();
    advance(3);
    expect(await shown()).toMatchObject({ fallback: 'sent_offers' });
  });
});

describe('the last seconds of a sale', () => {
  for (const [what, clockAheadMinutes] of [
    ['this computer’s clock is right', 0],
    ['this computer’s clock is ten minutes slow', -10],
  ] as const) {
    it(`nothing is posted once the time to send is over, when ${what}`, async () => {
      const steam = createFakeSteam(NOW);
      const { service, world, local } = await paired({ steam, clockAheadMinutes });
      const [sale] = world.salesToFollow;
      if (sale === undefined) throw new Error('fixture');
      // Over in three seconds by the true time: too late for the report.
      sale.sendBy = new Date(NOW.getTime() + 3_000).toISOString();
      expect(
        await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
      ).toMatchObject({
        state: 'not_sent',
        reason: 'not_to_send',
        problem: { message: 'The time to send this offer is over. Nothing was sent.' },
      });
      expect(sends(steam)).toBe(0);
      expect(local.get('sendRecords')).toBeUndefined();
    });
  }

  it('nothing is posted when the time ran out while Steam was slow to list the sent offers', async () => {
    const steam = createFakeSteam(NOW);
    const { service, world, advance } = await paired({ steam });
    const [sale] = world.salesToFollow;
    if (sale === undefined) throw new Error('fixture');
    sale.sendBy = new Date(NOW.getTime() + 20_000).toISOString();
    // Steam sets its time, and the answer takes twenty seconds more to arrive.
    const answeredAt = steam.now();
    steam.whenAsked = (path) => {
      if (!path.includes('GetTradeOffers')) return;
      steam.whenAsked = null;
      advance(20 / 60);
      steam.now = () => answeredAt;
    };
    expect(
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({ state: 'not_sent', reason: 'not_to_send' });
    expect(sends(steam)).toBe(0);
  });

  it('without Steam’s time, this computer’s fast clock alone stops nothing', async () => {
    const steam = createFakeSteam(NOW);
    steam.noClock = true;
    const { service, world } = await paired({ steam, clockAheadMinutes: 10 });
    const [sale] = world.salesToFollow;
    if (sale === undefined) throw new Error('fixture');
    sale.sendBy = new Date(NOW.getTime() + 60_000).toISOString();
    expect(
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({ state: 'sent' });
  });

  it('a clock ten minutes fast does not end a sale early', async () => {
    const { service, world } = await paired({ clockAheadMinutes: 10 });
    const [sale] = world.salesToFollow;
    if (sale === undefined) throw new Error('fixture');
    sale.sendBy = new Date(NOW.getTime() + 60_000).toISOString();
    expect(
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({ state: 'sent' });
  });
});

describe('between two follows', () => {
  /** A sale that has just sold, its offer sent: nothing else is under way. */
  async function sent() {
    const context = await paired({ ownWaits: true });
    without(context.world, 'cancel_offer', 'confirm', 'watch', 'wait_for_buyer');
    context.steam.offers = [];
    context.steam.trades = [];
    await context.service.follow();
    const [offer] = context.steam.offers;
    if (offer === undefined) throw new Error('no offer was sent');
    const looks = () =>
      context.steam.requests.filter(({ path }) => path === '/IEconService/GetTradeOffers/v1/')
        .length;
    /** What Floatline was last told of the offer. */
    const told = () =>
      context.world.observations
        .at(-1)
        ?.offers.find((seen) => seen.tradeOfferId === offer.tradeofferid)?.state;
    return { ...context, offer, looks, told };
  }

  it('the seller’s word on the phone and the buyer’s in Steam reach Floatline within fifteen seconds each', async () => {
    const { world, offer, told, pass } = await sent();
    expect(told()).toBe(9);
    const reports = world.observations.length;
    await pass(52);
    expect(world.observations).toHaveLength(reports);
    offer.trade_offer_state = 2;
    await pass(15);
    expect(told()).toBe(2);
    await pass(90);
    offer.trade_offer_state = 3;
    await pass(15);
    expect(told()).toBe(3);
    // One report for each change, and none for a look that found nothing.
    expect(world.observations).toHaveLength(reports + 2);
  });

  it('one look is one request to Steam: every fifteen seconds for five minutes, then one in each poll, and after an hour none', async () => {
    const { service, steam, looks, pass, advance } = await sent();
    const [before, asked] = [looks(), steam.requests.length];
    await pass(5 * 60);
    expect(looks() - before).toBe(20);
    expect(steam.requests.length - asked).toBe(20);
    await pass(60);
    expect(looks() - before).toBe(20);
    for (let poll = 0; poll < 4; poll += 1) {
      await service.poll();
      await pass(30);
    }
    expect(looks() - before).toBe(24);
    advance(55);
    await service.poll();
    await pass(30);
    expect(looks() - before).toBe(24);
  });

  it('a worker the browser stopped goes on at its next poll', async () => {
    const { restarted, offer, told, pass, looks } = await sent();
    const service = restarted();
    offer.trade_offer_state = 2;
    const before = looks();
    await pass(60);
    expect(looks()).toBe(before);
    await service.poll();
    await worked();
    expect(told()).toBe(2);
  });

  it('stops once Steam here is not the seller’s, their session has ended, or the extension is disconnected', async () => {
    const other = await sent();
    signInAs(other.steam, OTHER_STEAM_ID);
    const before = other.looks();
    await other.pass(60);
    expect(other.looks()).toBe(before);

    const signedOut = await sent();
    endSession(signedOut.steam, 'https://login.steampowered.example');
    await signedOut.pass(15);
    const asked = signedOut.steam.requests.length;
    await signedOut.pass(60);
    expect(signedOut.steam.requests).toHaveLength(asked);

    const over = await sent();
    await over.service.handle({ kind: 'disconnect' }, page);
    const then = over.looks();
    await over.pass(60);
    expect(over.looks()).toBe(then);
  });

  it('stops as Floatline has no sale to follow any more, whatever offer it was looking at', async () => {
    const { service, world, looks, pass } = await sent();
    world.salesToFollow = [];
    world.popup = { ...world.popup, sales: [] };
    await service.follow();
    const before = looks();
    await pass(60);
    await service.poll();
    await pass(60);
    expect(looks()).toBe(before);
  });

  it('asks nothing where no offer of a sale is out', async () => {
    const { service, world, steam, pass } = await paired({ ownWaits: true });
    without(world, 'send', 'cancel_offer', 'confirm');
    steam.offers = [];
    await service.poll();
    await pass(60);
    const asked = steam.requests.length;
    await service.poll();
    await pass(60);
    expect(steam.requests).toHaveLength(asked);
  });
});

describe('a poll', () => {
  const followsOf = (world: StubWorld) =>
    world.requests.filter((request) => request.path.endsWith('/sales/to-follow')).length;

  it('sends the offer of a sale that has just sold, and follows for it once', async () => {
    const { service, world, steam } = await paired({ ownWaits: true });
    await service.poll();
    expect(world.reports.map((report) => report.orderId)).toEqual([STUB_ORDERS.toSend]);
    expect(world.cancelled).toEqual([STUB_ORDERS.cancel]);
    const follows = followsOf(world);
    for (let poll = 0; poll < 5; poll += 1) await service.poll();
    expect(followsOf(world)).toBe(follows);
    expect(sends(steam)).toBe(1);
  });

  it('asks Steam over and over for nothing it could not send: that waits for the follows', async () => {
    const steam = createFakeSteam(NOW);
    steam.signedIn = null;
    const { service, world } = await paired({ steam, ownWaits: true });
    await service.poll();
    const [follows, asked] = [followsOf(world), steam.requests.length];
    expect(follows).toBeGreaterThan(0);
    for (let poll = 0; poll < 5; poll += 1) await service.poll();
    expect([followsOf(world), steam.requests.length]).toEqual([follows, asked]);
  });

  it('as the site asks for it comes at once, however often it is asked once in three seconds, and the last is not lost', async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const { service, world } = await paired();
      world.salesToFollow = [];
      world.popup = { ...world.popup, sales: [] };
      const polls = () =>
        world.requests.filter((request) => request.path.endsWith('/extension/popup')).length;
      const before = polls();
      const all = [service.look()];
      await vi.advanceTimersByTimeAsync(0);
      expect(polls() - before).toBe(1);
      for (let time = 0; time < 100; time += 1) {
        all.push(service.look());
        await vi.advanceTimersByTimeAsync(20);
      }
      expect(polls() - before).toBe(1);
      await vi.advanceTimersByTimeAsync(LOOK_GAP_MS);
      await Promise.all(all);
      expect(polls() - before).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asked for while another runs is run after it: what the first read may be older', async () => {
    const { service, world } = await paired({ ownWaits: true });
    world.salesToFollow = [];
    world.popup = { ...world.popup, sales: [] };
    const polls = () =>
      world.requests.filter((request) => request.path.endsWith('/extension/popup')).length;
    const before = polls();
    await Promise.all([service.poll(), service.poll(), service.poll()]);
    expect(polls() - before).toBe(2);
  });
});

describe('Steam’s cookie, changed as often as a page likes', () => {
  it('asks for one look at a time, and one more once the gap is over', async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const steam = createFakeSteam(NOW);
      const { service, world } = await paired({ steam });
      without(world, 'send', 'cancel_offer');
      endSession(steam, 'https://login.steampowered.example');
      await service.poll();
      await service.follow();
      const asksOfFloatline = () =>
        world.requests.filter((request) => request.path.endsWith('/sales/to-follow')).length;
      const [requests, asks] = [steam.requests.length, asksOfFloatline()];
      // The same token again and again: nothing is asked of anyone.
      for (let count = 0; count < 50; count += 1) await service.steamSignedIn();
      expect([steam.requests.length, asksOfFloatline()]).toEqual([requests, asks]);
      // Another token each time, twenty times a second for ten seconds, none that Steam takes.
      const all: Promise<void>[] = [];
      for (let count = 0; count < 200; count += 1) {
        steam.staleTokens.set(
          'cookie',
          fakeToken(steam.signedIn ?? '', { jti: `x${String(count)}` }),
        );
        all.push(service.steamSignedIn());
        await vi.advanceTimersByTimeAsync(50);
      }
      expect(asksOfFloatline()).toBe(asks + 1);
      // The last of them is not lost: it is looked at when the gap is over, and then it is quiet.
      steam.staleTokens.clear();
      steam.endedAt = null;
      await vi.advanceTimersByTimeAsync(COOKIE_LOOK_GAP_MS);
      await Promise.all(all);
      expect(asksOfFloatline()).toBe(asks + 2);
      expect(world.observations).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an ended session costs one request to Steam a follow, until the seller acts', async () => {
    const steam = createFakeSteam(NOW);
    const { service } = await paired({ steam });
    endSession(steam, 'https://login.steampowered.example');
    await service.follow();
    const before = steam.requests.length;
    await service.follow();
    expect(steam.requests.slice(before).map((request) => request.path)).toEqual([
      '/IEconService/GetTradeOffers/v1/',
    ]);
  });
});

/** A second sale to send, to the same buyer, of another copy. */
function secondSale(world: StubWorld): ExtensionSaleToFollow {
  const first = world.salesToFollow[0];
  if (first === undefined) throw new Error('fixture');
  const second: ExtensionSaleToFollow = {
    ...first,
    orderId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4f',
    reference: 'FL-ZZ2347',
    copy: { ...first.copy, assetId: '41000000025', listedAssetId: '41000000025' },
  };
  world.salesToFollow = [...world.salesToFollow, second];
  return second;
}

describe('a sale waiting for another’s send', () => {
  /** Steam holds the first send's answer until it is let go; meanwhile the second waits. */
  async function held() {
    const steam = createFakeSteam(NOW);
    const context = await paired({ steam });
    const second = secondSale(context.world);
    let letGo: () => void = () => undefined;
    steam.holdSend = new Promise((resolve) => {
      letGo = resolve;
    });
    const first = context.service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    const waiting = context.service.handle({ kind: 'send_offer', orderId: second.orderId }, page);
    await expect.poll(() => sends(steam)).toBe(1);
    return {
      ...context,
      steam,
      second,
      first,
      waiting,
      letGo: () => {
        letGo();
      },
    };
  }

  it('is not sent when Floatline stopped waiting for it meanwhile', async () => {
    const { steam, world, second, first, waiting, letGo, local } = await held();
    world.salesToFollow = world.salesToFollow.filter((sale) => sale.orderId !== second.orderId);
    letGo();
    expect(await first).toMatchObject({ state: 'sent' });
    expect(await waiting).toMatchObject({ state: 'not_sent', reason: 'not_to_send' });
    expect(sends(steam)).toBe(1);
    expect(Object.keys(local.get('sendRecords') ?? {})).toEqual([STUB_ORDERS.toSend]);
  });

  it('counts as not attempted until its own request goes, and from that moment as attempted', async () => {
    const { service, steam, second, first, waiting, letGo, local, advance } = await held();
    // The worker could stop here: nothing says the second was ever tried.
    expect(Object.keys(local.get('sendRecords') ?? {})).toEqual([STUB_ORDERS.toSend]);
    advance(3);
    steam.holdSend = null;
    steam.send = 'error';
    letGo();
    await first;
    await waiting;
    const record: unknown = Reflect.get(local.get('sendRecords') ?? {}, second.orderId);
    expect(record).toMatchObject({
      outcome: 'unknown',
      startedAt: new Date(NOW.getTime() + 3 * 60_000).toISOString(),
    });
    // Six seconds after that request, not after the wait began: no second offer.
    advance(0.1);
    steam.send = 'ok';
    expect(
      await service.handle({ kind: 'send_offer', orderId: second.orderId }, page),
    ).toMatchObject({ state: 'not_sent', reason: 'wait' });
    expect(sends(steam)).toBe(2);
  });
});

describe('a send whose header rule the browser does not take', () => {
  it('posts nothing, counts as no attempt, and the worker may send it later', async () => {
    const { service, steam, local, world } = await paired({ headerRule: 'refused' });
    expect(
      await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
    ).toMatchObject({
      state: 'not_sent',
      reason: 'not_asked',
      problem: { message: 'The browser stopped the offer. Nothing was sent.' },
    });
    expect(sends(steam)).toBe(0);
    expect(local.get('sendRecords')).toBeUndefined();
    expect(world.reports).toEqual([]);
  });
});

describe('the Steam session', () => {
  it('appears in no storage and in nothing this work says to the site, the popup, a Steam page or the API', async () => {
    const { service, world, written, local, session } = await paired();
    const answers: unknown[] = [];
    answers.push(await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, site));
    answers.push(await service.handle({ kind: 'cancel_offer', orderId: STUB_ORDERS.cancel }, page));
    await service.follow();
    answers.push(await service.handle({ kind: 'popup' }, page));
    answers.push(
      await service.handle(
        { kind: 'sent_offers_page' },
        { from: 'steam_page', tabId: 3, url: 'https://steamcommunity.com/id/x/tradeoffers/sent/' },
      ),
    );
    const everything = [
      ...world.requests.map((request) => JSON.stringify(request)),
      ...written,
      JSON.stringify([...local.entries()]),
      JSON.stringify([...session.entries()]),
      JSON.stringify(answers),
    ].join('\n');
    expect(world.requests.length).toBeGreaterThan(3);
    for (const secret of [FAKE_ACCESS_TOKEN, FAKE_SESSION_ID]) {
      expect(everything).not.toContain(secret);
    }
  });
});

/** Two exact open offers of one sale's copy to its buyer, as a repeated POST leaves them. */
function exactOffer(steam: FakeSteamWorld, id: string, assetId: string, minutesAgo: number) {
  const model = steam.offers[0];
  if (model === undefined) throw new Error('fixture');
  const created = Math.floor(NOW.getTime() / 1000) - minutesAgo * 60;
  steam.offers.push({
    ...structuredClone(model),
    tradeofferid: id,
    trade_offer_state: 9,
    items_to_give: [
      {
        appid: 730,
        contextid: '2',
        assetid: assetId,
        classid: '1',
        instanceid: '0',
        amount: '1',
        missing: false,
      },
    ],
    items_to_receive: [],
    time_created: created,
    time_updated: created,
  });
}

function offerState(steam: FakeSteamWorld, id: string): number | undefined {
  return steam.offers.find((offer) => offer.tradeofferid === id)?.trade_offer_state;
}

function cancelPosts(steam: FakeSteamWorld): string[] {
  return steam.requests
    .filter((request) => request.path.endsWith('/cancel'))
    .map((request) => request.path);
}

describe('no second open offer outlives a sale', () => {
  it('right after a send, a second exact offer the browser’s repeat made is cancelled', async () => {
    const steam = createFakeSteam(NOW);
    steam.send = 'twice';
    const { service, world } = await paired({ steam });
    without(world, 'cancel_offer');
    const outcome = await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    expect(outcome).toMatchObject({ state: 'sent', tradeOfferId: '7300000100' });
    // The one Steam answered with stays; the repeat's is cancelled, without a click.
    expect(offerState(steam, '7300000100')).toBe(9);
    expect(offerState(steam, '7300000101')).toBe(6);
    expect(cancelPosts(steam)).toEqual(['/tradeoffer/7300000101/cancel']);
    // At once after the send, before the follow that comes after it reads the trade history.
    const calls = steamCalls(steam);
    const sendAt = calls.indexOf('POST community /tradeoffer/new/send');
    const cancelAt = calls.indexOf('POST community /tradeoffer/7300000101/cancel');
    const followAt = calls.indexOf('GET api /IEconService/GetTradeHistory/v1/', sendAt);
    expect(cancelAt).toBeGreaterThan(sendAt);
    expect(cancelAt).toBeLessThan(followAt);
    expect(world.reports.map((report) => report.body.tradeOfferId)).toEqual(['7300000100']);
  });

  it('a follow keeps the oldest of two exact offers and cancels the other, leaving the seller’s own', async () => {
    const steam = createFakeSteam(NOW);
    const { service } = await paired({ steam });
    exactOffer(steam, '7300000060', '41000000017', 10);
    exactOffer(steam, '7300000061', '41000000017', 5);
    // An offer of the copy with something more is the seller's own: left alone.
    exactOffer(steam, '7300000062', '41000000017', 4);
    const own = steam.offers.at(-1);
    const first = own?.items_to_give?.[0];
    if (own === undefined || first === undefined) throw new Error('fixture');
    own.items_to_give?.push({ ...first, assetid: '41000000025' });
    await service.follow();
    expect(offerState(steam, '7300000060')).toBe(9);
    expect(offerState(steam, '7300000061')).toBe(6);
    expect(offerState(steam, '7300000062')).toBe(9);
  });

  it('at cancel_offer, every open offer of the copy to the buyer is cancelled before the word', async () => {
    const steam = createFakeSteam(NOW);
    const { service, world } = await paired({ steam });
    // Beside the named offer 7300000002: a duplicate, and one with something more.
    exactOffer(steam, '7300000063', '41000000067', 30);
    exactOffer(steam, '7300000064', '41000000067', 20);
    const more = steam.offers.at(-1);
    more?.items_to_receive?.push({
      appid: 730,
      contextid: '2',
      assetid: '42000000123',
      classid: '1',
      instanceid: '0',
      amount: '1',
      missing: false,
    });
    const outcome = await service.handle(
      { kind: 'cancel_offer', orderId: STUB_ORDERS.cancel },
      page,
    );
    expect(outcome).toMatchObject({ state: 'cancelled', report: { state: 'reported' } });
    for (const id of ['7300000002', '7300000063', '7300000064']) {
      expect(offerState(steam, id)).toBe(6);
    }
    expect(world.cancelled).toEqual([STUB_ORDERS.cancel]);
  });

  it('a cancel Steam refuses for one of them gives no word, and says which', async () => {
    const steam = createFakeSteam(NOW);
    steam.refuseCancelOf.add('7300000063');
    const { service, world } = await paired({ steam });
    exactOffer(steam, '7300000063', '41000000067', 30);
    const outcome = await service.handle(
      { kind: 'cancel_offer', orderId: STUB_ORDERS.cancel },
      page,
    );
    expect(outcome).toMatchObject({ state: 'not_cancelled', reason: 'steam_refused' });
    expect(outcome.state === 'not_cancelled' && outcome.problem.message).toContain('7300000063');
    expect(offerState(steam, '7300000002')).toBe(6);
    expect(world.cancelled).toEqual([]);
  });

  it('an offer the sale names but that goes to someone else is never reported', async () => {
    const { service, world } = await paired();
    world.salesToFollow = world.salesToFollow.map((sale) =>
      sale.orderId === STUB_ORDERS.cancel
        ? { ...sale, offer: { tradeOfferId: '7300000077' } }
        : sale,
    );
    await service.follow();
    expect(JSON.stringify(world.observations)).not.toContain('7300000077');
  });
});

describe('the send records', () => {
  it('two sales sending at once both keep their record', async () => {
    const { service, world, local } = await paired();
    const second = secondSale(world);
    await Promise.all([
      service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page),
      service.handle({ kind: 'send_offer', orderId: second.orderId }, page),
    ]);
    expect(Object.keys(local.get('sendRecords') ?? {}).sort()).toEqual(
      [STUB_ORDERS.toSend, second.orderId].sort(),
    );
  });
});

describe('Steam’s answers from elsewhere and its clock', () => {
  it('a page Steam sends to another host is not read, and every other place is still asked', async () => {
    const steam = createFakeSteam(NOW);
    steam.tokenAt = new Set(['profile_edit']);
    steam.redirects.set('/', 'https://login.steampowered.example/');
    const { service, world } = await paired({ steam });
    without(world, 'send', 'cancel_offer');
    await service.follow();
    expect(world.observations).toHaveLength(1);
    const state = await service.handle({ kind: 'popup' }, page);
    expect(state.paired && state.steam).toBe('found');
  });

  it('a read or a send answered with a redirect is not followed, and nothing is reported', async () => {
    const steam = createFakeSteam(NOW);
    steam.redirects.set('/tradeoffer/new/send', 'https://steamcommunity.com/login/');
    const { service, world } = await paired({ steam });
    const outcome = await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    // Where it was sent on to, no one said, nor what became of the offer.
    expect(outcome).toMatchObject({
      state: 'not_sent',
      reason: 'steam_unknown',
      fallback: 'sent_offers',
    });
    expect(world.reports).toEqual([]);
    steam.redirects.set('/IEconService/GetTradeOffers/v1/', 'https://elsewhere.example/');
    await service.follow();
    expect(world.observations).toEqual([]);
  });

  it('a clock running fast hides no offer Steam made after a lost answer', async () => {
    const steam = createFakeSteam(NOW);
    steam.send = 'lose';
    const { service, advance } = await paired({ steam, clockAheadMinutes: 30 });
    await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    // The buyer took the offer Steam made; Floatline still says "send".
    const made = steam.offers.find((offer) => offer.tradeofferid === '7300000100');
    if (made === undefined) throw new Error('fixture');
    made.trade_offer_state = 3;
    steam.send = 'ok';
    advance(3);
    const again = await service.handle({ kind: 'send_offer', orderId: STUB_ORDERS.toSend }, page);
    expect(again).toMatchObject({ state: 'not_sent', reason: 'already_sent' });
    expect(sends(steam)).toBe(1);
  });
});

describe('the report limit’s edges', () => {
  it('a 429 with no body from the observations route is the report limit', async () => {
    const api = createHttpApi(API, () => Promise.resolve(new Response('', { status: 429 })));
    const answer = await api.reportObservations('flxe_x', {
      steamId: '76561202254765730',
      offers: [],
      trades: [],
    });
    expect(!answer.ok && answer.failure.kind === 'refused' && answer.failure.code).toBe(
      'too_many_observations',
    );
  });

  it('waits at most an hour, whatever Retry-After says', async () => {
    const { service, world, advance } = await paired();
    world.observationLimit = 1;
    world.observationRetryAfter = 86_400;
    await service.follow();
    await service.follow();
    expect(world.observationsRefused).toBe(1);
    world.observationLimit = 20;
    advance(59);
    await service.follow();
    expect(world.observations).toHaveLength(1);
    advance(2);
    await service.follow();
    expect(world.observations).toHaveLength(2);
  });
});

/** Sale 2 of the stub's copy, bought again by the same buyer, with its offer out. */
function soldAgain(world: StubWorld, offer: string): ExtensionSaleToFollow {
  const first = world.salesToFollow[0];
  if (first === undefined) throw new Error('fixture');
  return {
    ...first,
    orderId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c50',
    reference: 'FL-ZZ2348',
    step: 'wait_for_buyer',
    buyerTradeUrl: null,
    offer: { tradeOfferId: offer },
  };
}

describe('a copy sold twice to one buyer', () => {
  for (const order of ['live first', 'ended first'] as const) {
    for (const namesOne of [true, false]) {
      it(`a follow cancels what the ended sale left open and never the live sale’s offer (${order}, the ended sale ${namesOne ? 'naming' : 'naming no'} offer)`, async () => {
        const steam = createFakeSteam(NOW);
        const context = await paired({ steam });
        const { service, world } = context;
        // Sale 1 ended (watch) with its offer O1 still open; sale 2 names its offer O2.
        exactOffer(steam, '7300000070', '41000000017', 60);
        exactOffer(steam, '7300000071', '41000000017', 5);
        const first = world.salesToFollow[0];
        if (first === undefined) throw new Error('fixture');
        const ended: ExtensionSaleToFollow = {
          ...first,
          step: 'watch',
          orderEnded: true,
          buyerTradeUrl: null,
          offer: namesOne ? { tradeOfferId: '7300000070' } : null,
        };
        const live = soldAgain(world, '7300000071');
        world.salesToFollow = order === 'live first' ? [live, ended] : [ended, live];
        await service.follow();
        expect(offerState(steam, '7300000070')).toBe(6);
        expect(offerState(steam, '7300000071')).toBe(9);
        // Nor does the seller's own Cancel for the ended sale reach the live one.
        await service.handle({ kind: 'cancel_offer', orderId: first.orderId }, page);
        expect(offerState(steam, '7300000071')).toBe(9);
        // A leftover's end is told by the follow, with no cancel word.
        expect(world.cancelled).toEqual([]);
      });
    }
  }

  it('a sale at cancel_offer cancels its own offers and never the live sale’s named one', async () => {
    const steam = createFakeSteam(NOW);
    const { service, world } = await paired({ steam });
    exactOffer(steam, '7300000074', '41000000017', 60);
    exactOffer(steam, '7300000075', '41000000017', 5);
    const first = world.salesToFollow[0];
    if (first === undefined) throw new Error('fixture');
    const ended: ExtensionSaleToFollow = {
      ...first,
      step: 'cancel_offer',
      buyerTradeUrl: null,
      offer: { tradeOfferId: '7300000074' },
    };
    world.salesToFollow = [ended, soldAgain(world, '7300000075')];
    world.popup = {
      ...world.popup,
      sales: world.popup.sales.map((sale) =>
        sale.orderId === first.orderId
          ? {
              ...sale,
              state: {
                state: 'cancel_offer',
                tradeOfferId: '7300000074',
                offerEndsAt: NOW.toISOString(),
                checkFrom: null,
              },
            }
          : sale,
      ),
    };
    const outcome = await service.handle({ kind: 'cancel_offer', orderId: first.orderId }, page);
    expect(outcome.state).toBe('cancelled');
    expect(offerState(steam, '7300000074')).toBe(6);
    expect(offerState(steam, '7300000075')).toBe(9);
  });

  it('a sale at watch never keeps one: of two open offers it left, both are cancelled', async () => {
    const steam = createFakeSteam(NOW);
    const { service, world } = await paired({ steam });
    exactOffer(steam, '7300000086', '41000000017', 60);
    exactOffer(steam, '7300000087', '41000000017', 5);
    const first = world.salesToFollow[0];
    if (first === undefined) throw new Error('fixture');
    world.salesToFollow = [
      { ...first, step: 'watch', buyerTradeUrl: null, offer: null, orderEnded: true },
    ];
    await service.follow();
    expect(offerState(steam, '7300000086')).toBe(6);
    expect(offerState(steam, '7300000087')).toBe(6);
  });

  it('keeps the offer the sale names even when another exact offer is older', async () => {
    const steam = createFakeSteam(NOW);
    const { service, world } = await paired({ steam });
    exactOffer(steam, '7300000072', '41000000017', 60);
    exactOffer(steam, '7300000073', '41000000017', 5);
    world.salesToFollow = [soldAgain(world, '7300000073')];
    await service.follow();
    expect(offerState(steam, '7300000073')).toBe(9);
    expect(offerState(steam, '7300000072')).toBe(6);
  });
});

describe('the cancel word waits for Steam to show it', () => {
  it('gives no word when Steam answers the cancel but still lists the offer open', async () => {
    const steam = createFakeSteam(NOW);
    steam.cancelDoesNothingTo.add('7300000002');
    const { service, world } = await paired({ steam });
    const outcome = await service.handle(
      { kind: 'cancel_offer', orderId: STUB_ORDERS.cancel },
      page,
    );
    expect(outcome).toMatchObject({ state: 'not_cancelled' });
    expect(outcome.state === 'not_cancelled' && outcome.problem.message).toContain('7300000002');
    expect(world.cancelled).toEqual([]);
  });

  it('gives no word when the read after the cancel fails', async () => {
    const steam = createFakeSteam(NOW);
    steam.readsFailAfterCancel = true;
    const { service, world } = await paired({ steam });
    const outcome = await service.handle(
      { kind: 'cancel_offer', orderId: STUB_ORDERS.cancel },
      page,
    );
    expect(outcome).toMatchObject({ state: 'not_cancelled' });
    expect(offerState(steam, '7300000002')).toBe(6);
    expect(world.cancelled).toEqual([]);
  });
});

describe('leftovers are an ended order’s alone', () => {
  it('a live sale at watch keeps its open offer not yet named', async () => {
    const steam = createFakeSteam(NOW);
    const { service, world } = await paired({ steam });
    exactOffer(steam, '7300000090', '41000000017', 5);
    const first = world.salesToFollow[0];
    if (first === undefined) throw new Error('fixture');
    // Live (orderEnded false) at watch, e.g. the buyer has no trade link just now.
    world.salesToFollow = [{ ...first, step: 'watch', buyerTradeUrl: null, offer: null }];
    await service.follow();
    expect(offerState(steam, '7300000090')).toBe(9);
    const state = await service.handle({ kind: 'popup' }, page);
    expect(state.paired && state.follow[first.orderId]?.leftover).toEqual([]);
    expect(
      await service.handle({ kind: 'cancel_offer', orderId: first.orderId }, page),
    ).toMatchObject({ state: 'not_cancelled', reason: 'not_to_cancel' });
    expect(offerState(steam, '7300000090')).toBe(9);
  });

  it('cancels an ended sale’s leftover that asks for nothing back by itself, even giving more', async () => {
    const steam = createFakeSteam(NOW);
    const { service, world, notifications } = await paired({ steam });
    exactOffer(steam, '7300000091', '41000000017', 30);
    const gift = steam.offers.at(-1);
    const item = gift?.items_to_give?.[0];
    if (gift === undefined || item === undefined) throw new Error('fixture');
    gift.items_to_give?.push({ ...item, assetid: '41000000025' });
    const first = world.salesToFollow[0];
    if (first === undefined) throw new Error('fixture');
    world.salesToFollow = [
      { ...first, step: 'watch', buyerTradeUrl: null, offer: null, orderEnded: true },
    ];
    await service.follow();
    expect(offerState(steam, '7300000091')).toBe(6);
    // It may have been the seller's own present: they are told, once, and the popup keeps it said.
    await service.follow();
    expect(notifications.filter((item) => item.title === 'Offer canceled')).toEqual([
      {
        id: 'canceled:FL-7K2M9Q:7300000091',
        title: 'Offer canceled',
        message: 'Bayonet | Tiger Tooth (Factory New). Canceled an offer for a sale that ended.',
        button: null,
      },
    ]);
    const state = await service.handle({ kind: 'popup' }, page);
    expect(state.paired && state.follow[first.orderId]?.canceledItem).toBe(
      'Bayonet | Tiger Tooth (Factory New)',
    );
  });

  it('an ended sale’s leftover that asks for items back waits for the seller’s Cancel', async () => {
    const steam = createFakeSteam(NOW);
    const { service, world, notifications } = await paired({ steam });
    exactOffer(steam, '7300000092', '41000000017', 30);
    const trade = steam.offers.at(-1);
    const item = trade?.items_to_give?.[0];
    if (trade === undefined || item === undefined) throw new Error('fixture');
    trade.items_to_receive = [{ ...item, assetid: '42000000555' }];
    const first = world.salesToFollow[0];
    if (first === undefined) throw new Error('fixture');
    world.salesToFollow = [
      { ...first, step: 'watch', buyerTradeUrl: null, offer: null, orderEnded: true },
    ];
    await service.follow();
    expect(offerState(steam, '7300000092')).toBe(9);
    // The worker does not even start a cancel for it: one look at Steam, no cancel request.
    expect(steamCalls(steam).filter((call) => call.includes('GetTradeOffers'))).toHaveLength(1);
    expect(cancelPosts(steam)).toEqual([]);
    const state = await service.handle({ kind: 'popup' }, page);
    expect(state.paired && state.follow[first.orderId]).toMatchObject({
      leftover: ['7300000092'],
      leftoverAsking: ['7300000092'],
    });
    // The seller's own click cancels it, and they need not be told of their own.
    expect(await service.handle({ kind: 'cancel_offer', orderId: first.orderId }, page)).toEqual({
      state: 'cleared',
    });
    expect(offerState(steam, '7300000092')).toBe(6);
    expect(notifications.map((item) => item.title)).not.toContain('Offer canceled');
  });
});

describe('the worker by itself among an ended sale’s leftovers', () => {
  it('cancels the one given for nothing and leaves the one that asks for items back', async () => {
    const steam = createFakeSteam(NOW);
    const { service, world } = await paired({ steam });
    exactOffer(steam, '7300000093', '41000000017', 40);
    exactOffer(steam, '7300000094', '41000000017', 30);
    const trade = steam.offers.at(-1);
    const item = trade?.items_to_give?.[0];
    if (trade === undefined || item === undefined) throw new Error('fixture');
    trade.items_to_receive = [{ ...item, assetid: '42000000556' }];
    const first = world.salesToFollow[0];
    if (first === undefined) throw new Error('fixture');
    world.salesToFollow = [
      { ...first, step: 'watch', buyerTradeUrl: null, offer: null, orderEnded: true },
    ];
    await service.follow();
    expect(offerState(steam, '7300000093')).toBe(6);
    expect(offerState(steam, '7300000094')).toBe(9);
  });
});

/**
 * Following, sending and cancelling in the browser: the worker's own requests to the fake Steam
 * (two servers on 127.0.0.1 that the test build names as Steam's hosts), with the browser's real
 * fetch, cookies and the real `Referer` rule.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { STUB_ORDERS, STUB_SELLER_STEAM_ID, STUB_TRADE_URL } from '../src/api/stub.ts';
import { DEVELOPMENT_EXTENSION_ID } from '../src/manifest.ts';
import {
  endSession,
  FAKE_ACCESS_TOKEN,
  FAKE_COOKIE,
  FAKE_SESSION_ID,
  fakeToken,
  signInAs,
} from '../test/support/fake-steam.ts';
import {
  expect,
  launchBrowser,
  openPopup,
  pairFromSite,
  signInToSteam,
  stopSettledWorker,
  STEAM_SIGN_IN,
  SITE,
  STEAM_COMMUNITY_PORT,
  test,
} from './support/harness.ts';

const COOKIE_VALUE = FAKE_COOKIE.slice(FAKE_COOKIE.indexOf('=') + 1);

/** What the Floatline site sends through `externally_connectable`: its Send, or its question first. */
function sendFromSite(
  site: Page,
  orderId: string,
  type: 'floatline/send-offer' | 'floatline/by-hand' = 'floatline/send-offer',
): Promise<unknown> {
  return site.evaluate(
    ({ id, type, order }) =>
      new Promise((resolve) => {
        const chromeObject: unknown = Reflect.get(window, 'chrome');
        const runtime: unknown =
          typeof chromeObject === 'object' && chromeObject !== null
            ? Reflect.get(chromeObject, 'runtime')
            : undefined;
        const send: unknown =
          typeof runtime === 'object' && runtime !== null
            ? Reflect.get(runtime, 'sendMessage')
            : undefined;
        if (typeof send !== 'function') {
          resolve('no channel');
          return;
        }
        Reflect.apply(send, runtime, [id, { type, version: 1, orderId: order }, resolve]);
      }),
    { id: DEVELOPMENT_EXTENSION_ID, type, order: orderId },
  );
}

/** The sale's row once the worker sent its offer by itself. */
function sentRow(popup: Page) {
  return popup.locator(`[data-order="${STUB_ORDERS.toSend}"][data-state="sent"]`);
}

function sends(steam: { requests: readonly { path: string }[] }): number {
  return steam.requests.filter((request) => request.path === '/tradeoffer/new/send').length;
}

/**
 * The worker is done with the sales: the popup shows what came of one a moment before, and until then Steam's own page is told
 * that the worker is at it.
 */
async function followEnds(popup: Page): Promise<void> {
  await popup.evaluate(async () => {
    await chrome.runtime.sendMessage({ kind: 'follow' });
  });
}

/** Five minutes later, as far as the record of the last try says: Steam has had its two. */
async function fiveMinutesLater(popup: Page): Promise<void> {
  await popup.evaluate(async () => {
    const { sendRecords } = await chrome.storage.local.get('sendRecords');
    const text = JSON.stringify(sendRecords).replace(
      /"startedAt":"[^"]+"/,
      `"startedAt":"${new Date(Date.now() - 300_000).toISOString()}"`,
    );
    await chrome.storage.local.set({ sendRecords: JSON.parse(text) as unknown });
  });
}

test.describe('following and sending in a browser', () => {
  test('asks Steam nothing while there is no sale to follow', async ({
    context,
    extensionId,
    stub,
    steam,
  }) => {
    stub.salesToFollow = [];
    await signInToSteam(context, steam);
    await pairFromSite(context);
    const popup = await openPopup(context, extensionId);
    await expect(popup.getByTestId('sale-view')).toBeVisible();
    await expect
      .poll(() => stub.requests.some((request) => request.path.endsWith('/sales/to-follow')))
      .toBe(true);
    await popup.waitForTimeout(500);
    expect(steam.requests).toEqual([]);
  });

  test('compares the Steam account at pairing and at every opening, sale or none, asking Steam nothing', async ({
    context,
    extensionId,
    stub,
    steam,
  }) => {
    stub.salesToFollow = [];
    stub.popup = { ...stub.popup, sales: [] };
    signInAs(steam, '76561202254765732');
    await signInToSteam(context, steam);
    const site = await context.newPage();
    await site.goto(`${SITE}/account/trading-setup`);
    await site.click('#pair');
    await expect(site.locator('#result')).toHaveText(
      '{"type":"floatline/pair-failed","reason":"steam_account_mismatch"}',
    );
    expect(stub.tokens.size).toBe(0);

    // The seller's account: the same code pairs, and the popup shows the check.
    signInAs(steam, STUB_SELLER_STEAM_ID);
    await signInToSteam(context, steam);
    await pairFromSite(context);
    let popup = await openPopup(context, extensionId);
    await expect(popup.getByText('Same Steam account as Floatline')).toBeVisible();
    await expect(popup.getByTestId('trouble')).toHaveCount(0);
    await popup.close();

    // Another account signed in since: said when the popup opens.
    signInAs(steam, '76561202254765732');
    await signInToSteam(context, steam);
    popup = await openPopup(context, extensionId);
    await expect(popup.getByText('Same Steam account as Floatline')).toHaveCount(0);
    await expect(popup.getByTestId('trouble')).toContainText(
      'Steam is signed in to another accountFloatline is linked to Player One',
    );
    // The browser's own cookie says whose Steam it is: Steam is asked nothing.
    expect(steam.requests).toEqual([]);
    expect(stub.observations).toEqual([]);
  });

  test('an offer goes out by itself: exactly the sold copy with Steam’s Referer, reported, and the open sale’s steps tick off', async ({
    context,
    extensionId,
    stub,
    steam,
  }) => {
    await signInToSteam(context, steam);
    await pairFromSite(context);
    const popup = await openPopup(context, extensionId);
    const sale = popup.getByTestId('sale-view');
    await expect(sale).toHaveAttribute('data-stage', 'confirm');
    await expect(sale).toContainText('Buyer checked. No trade hold.');
    await expect(sale).toContainText('Offer #7300000100 · tagged FL-7K2M9Q');
    await popup.getByTestId('back').click();
    await expect(sentRow(popup)).toContainText('Confirm in app');
    expect(sends(steam)).toBe(1);
    const post = steam.requests.find((request) => request.path === '/tradeoffer/new/send');
    const link = new URL(STUB_TRADE_URL);
    expect(post?.headers.referer).toBe(
      `http://127.0.0.1:${String(STEAM_COMMUNITY_PORT)}/tradeoffer/new/${link.search}`,
    );
    // The rule was this one send's: only the cancel's stands.
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    expect(
      await worker.evaluate(async () =>
        (await chrome.declarativeNetRequest.getSessionRules()).map((rule) => rule.id),
      ),
    ).toEqual([7302]);
    expect(post?.headers.cookie).toContain(FAKE_COOKIE);
    const form = new URLSearchParams(post?.body ?? '');
    expect(JSON.parse(form.get('json_tradeoffer') ?? '')).toMatchObject({
      me: { assets: [{ appid: 730, contextid: '2', amount: 1, assetid: '41000000017' }] },
      them: { assets: [] },
    });
    expect(stub.reports.map((report) => [report.orderId, report.body.tradeOfferId])).toEqual([
      [STUB_ORDERS.toSend, '7300000100'],
    ]);
    // Followed at once: the new offer is among what was reported.
    await expect
      .poll(() =>
        stub.observations.flatMap((report) => report.offers.map((offer) => offer.tradeOfferId)),
      )
      .toContain('7300000100');
    // The Referer rule touches nothing else: Steam's reads carried none of it.
    for (const request of steam.requests.filter((item) => item.method === 'GET')) {
      expect(request.headers.referer).toBeUndefined();
    }
  });

  test('an ended session: the browser stops the way to Steam’s sign-in, the popup says Open Steam, and Steam’s page in a tab mends it', async ({
    context,
    extensionId,
    stub,
    steam,
  }) => {
    await signInToSteam(context, steam);
    endSession(steam, STEAM_SIGN_IN);
    await pairFromSite(context);
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const popup = await openPopup(context, extensionId);
    await expect(popup.getByTestId('trouble')).toContainText('Your Steam session ended');
    await followEnds(popup);
    // The sale can still be opened, and Send pressed there.
    await popup.getByTestId(`open-${STUB_ORDERS.toSend}`).click();
    await popup.getByTestId('sale-send').click();
    await expect(popup.getByTestId('popup-notice')).toContainText(
      'Your Steam session ended. Nothing was sent.',
    );
    await expect(popup.getByTestId('trouble')).toContainText('Your Steam session ended');
    // Nobody need have pressed: the browser says it too.
    const told = () =>
      worker.evaluate(async () => Object.keys(await chrome.notifications.getAll()));
    await expect.poll(told).toContain('not-sent:FL-7K2M9Q');
    await expect(popup.locator('body')).not.toContainText('not answering');
    const badge = () =>
      worker.evaluate(async () => [
        await chrome.action.getBadgeText({}),
        await chrome.action.getTitle({}),
      ]);
    expect(await badge()).toEqual(['!', 'Open Steam']);
    // The browser followed for the extension no further than the sign-in host's first word.
    expect(steam.requests.some((request) => request.path === '/login/settoken')).toBe(false);
    expect(sends(steam)).toBe(0);
    expect(stub.observations).toEqual([]);

    const opened = context.waitForEvent('page');
    await popup.getByTestId('open-steam').click();
    const tab = await opened;
    await expect.poll(() => tab.url()).toContain('/login/home/');
    // Steam has renewed its cookie there: the extension looks again by itself, and sends.
    await expect.poll(() => stub.observations.length).toBeGreaterThan(0);
    await expect.poll(badge).not.toEqual(['!', 'Open Steam']);
    await expect.poll(() => stub.reports.length).toBe(1);
    const again = await openPopup(context, extensionId);
    await expect(sentRow(again)).toBeVisible();
    await expect(again.getByTestId('trouble')).toHaveCount(0);
    expect(sends(steam)).toBe(1);
  });

  test('a sale the site hears of is sent in seconds, and what becomes of its offer is told in seconds, in an open popup too', async ({
    context,
    extensionId,
    stub,
    steam,
  }) => {
    test.setTimeout(60_000);
    const [sold, toSend] = [stub.popup.sales[0], stub.salesToFollow[0]];
    if (sold === undefined || toSend === undefined) throw new Error('fixture');
    stub.popup = { ...stub.popup, sales: [] };
    stub.salesToFollow = [];
    steam.offers = [];
    await signInToSteam(context, steam);
    await pairFromSite(context);
    const site = await context.newPage();
    await site.goto(`${SITE}/market`);

    stub.popup = { ...stub.popup, sales: [sold] };
    stub.salesToFollow = [toSend];
    await site.evaluate((id) => {
      void chrome.runtime.sendMessage(id, { type: 'floatline/look', version: 1 });
    }, DEVELOPMENT_EXTENSION_ID);
    await expect.poll(() => stub.reports.length, { timeout: 5_000 }).toBe(1);
    expect(sends(steam)).toBe(1);

    const told = () => stub.observations.at(-1)?.offers.map(({ state }) => state);
    await expect.poll(told).toEqual([9]);
    const [offer] = steam.offers;
    if (offer === undefined) throw new Error('no offer was made');
    const popup = await openPopup(context, extensionId);
    await popup.getByTestId(`open-${STUB_ORDERS.toSend}`).click();
    const sale = popup.getByTestId('sale-view');
    await expect(sale).toHaveAttribute('data-stage', 'confirm');
    // On the seller's phone.
    offer.trade_offer_state = 2;
    await expect.poll(told, { timeout: 20_000 }).toEqual([2]);
    await expect(sale).toHaveAttribute('data-stage', 'waiting');
  });

  test('the site’s message sends once; a second message sends nothing again', async ({
    context,
    stub,
    steam,
  }) => {
    await signInToSteam(context, steam);
    await pairFromSite(context);
    const site = await context.newPage();
    await site.goto(`${SITE}/sell`);
    expect(await sendFromSite(site, STUB_ORDERS.toSend)).toEqual({
      type: 'floatline/offer-sent',
      tradeOfferId: '7300000100',
      confirmation: 'mobile',
    });
    // The offer is out: the second message is answered with it, and nothing is sent.
    expect(await sendFromSite(site, STUB_ORDERS.toSend)).toEqual({
      type: 'floatline/offer-sent',
      tradeOfferId: '7300000100',
      confirmation: 'mobile',
    });
    expect(sends(steam)).toBe(1);
    expect(stub.reports).toHaveLength(1);
  });

  test('what the browser tells the site: no such extension there, or one that took the sale and went silent', async ({
    context,
    steam,
  }) => {
    await signInToSteam(context, steam);
    await pairFromSite(context);
    const site = await context.newPage();
    await site.goto(`${SITE}/sell`);
    /** The words of Chrome's `lastError`, which are all the site has to go by. */
    const errorOf = (extension: string) =>
      site.evaluate(
        ({ id, orderId }) =>
          new Promise<string>((resolve) => {
            chrome.runtime.sendMessage(
              id,
              { type: 'floatline/send-offer', version: 1, orderId },
              () => {
                resolve(chrome.runtime.lastError?.message ?? '');
              },
            );
          }),
        { id: extension, orderId: STUB_ORDERS.toSend },
      );
    expect(await errorOf('a'.repeat(32))).toContain('Receiving end does not exist');

    // Steam has taken the offer and not answered yet when the browser stops the worker.
    let letGo: () => void = () => undefined;
    steam.holdSend = new Promise((resolve) => {
      letGo = resolve;
    });
    const silent = errorOf(DEVELOPMENT_EXTENSION_ID);
    await expect.poll(() => sends(steam)).toBe(1);
    await stopSettledWorker(context);
    const said = await silent;
    letGo();
    expect(said).toMatch(/closed before a response was received/);
    expect(said).not.toContain('Receiving end does not exist');
  });

  test('when Steam refuses, the popup says what Steam said and offers Steam’s own page', async ({
    context,
    extensionId,
    stub,
    steam,
  }) => {
    steam.send = 'refuse';
    await signInToSteam(context, steam);
    await pairFromSite(context);
    const popup = await openPopup(context, extensionId);
    const row = popup.locator(`[data-order="${STUB_ORDERS.toSend}"]`);
    await expect(row).toContainText('You have sent too many trade offers');
    await expect(row.getByRole('button', { name: 'Open in Steam' })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    expect(stub.reports).toEqual([]);
    expect(sends(steam)).toBe(1);
  });

  test('after an answer that does not rule the offer out, Steam’s own page holds it back too', async ({
    context,
    extensionId,
    scene,
    steam,
  }) => {
    steam.send = 'error';
    await signInToSteam(context, steam);
    await pairFromSite(context);
    const popup = await openPopup(context, extensionId);
    const row = popup.locator(`[data-order="${STUB_ORDERS.toSend}"]`);
    await expect(row).toContainText('An offer for this sale may be out already.');
    await expect(row.getByRole('button', { name: 'Open offers' })).toBeVisible();
    await expect(popup.getByRole('button', { name: 'Open in Steam' })).toHaveCount(0);
    await followEnds(popup);

    // The buyer's link, as the site shows it to the seller.
    const page = await context.newPage();
    await page.goto(STUB_TRADE_URL);
    const panel = page.locator('#floatline-trade-offer-panel');
    await expect(
      panel.getByText(/Steam may still be making the last offer for this sale/),
    ).toBeVisible();
    await expect(panel.getByTestId('panel-send')).toHaveCount(0);
    await expect(panel.getByTestId('panel-offers')).toHaveAttribute(
      'href',
      'https://steamcommunity.com/my/tradeoffers/sent/',
    );
    // The seller puts the item in by hand and presses Steam's own button.
    await page.evaluate(() => {
      const select: unknown = Reflect.get(window, 'TradePageSelectInventory');
      const you: unknown = Reflect.get(window, 'UserYou');
      if (typeof select === 'function') Reflect.apply(select, window, [you, 730, '2']);
    });
    await page.locator('#item730_2_41000000017').waitFor({ state: 'attached' });
    await page.evaluate(() => {
      const item = document.getElementById('item730_2_41000000017');
      const move: unknown = Reflect.get(window, 'MoveItemToTrade');
      if (typeof move === 'function') Reflect.apply(move, window, [item]);
    });
    await page.click('#you_notready');
    await page.click('#trade_confirmbtn');
    await page.waitForTimeout(300);
    expect(scene.steamPosts).toEqual([]);
    expect(sends(steam)).toBe(1);
  });

  test('an error on Steam’s own page that leaves the offer open holds the page, and the popup and the site know', async ({
    context,
    extensionId,
    scene,
    stub,
    steam,
  }) => {
    await signInToSteam(context, steam);
    await pairFromSite(context);
    const site = await context.newPage();
    await site.goto(SITE);
    const byHand = () => sendFromSite(site, STUB_ORDERS.toSend, 'floatline/by-hand');
    expect(await byHand()).toEqual({ type: 'floatline/by-hand-allowed', allowed: true });
    scene.sendAnswer = {
      status: 500,
      body: {
        strError: 'There was an error sending your trade offer.  Please try again later. (26)',
      },
    };
    const page = await context.newPage();
    await page.goto(STUB_TRADE_URL);
    const panel = page.locator('#floatline-trade-offer-panel');
    await expect(panel.locator('[data-check="item"]')).toHaveAttribute('data-state', 'pass');
    await panel.getByTestId('panel-send').click();
    await expect(panel.getByText(/may be out already/)).toBeVisible();
    await expect(panel.getByTestId('panel-send')).toHaveCount(0);
    await expect(panel.getByTestId('panel-offers')).toBeVisible();
    // Steam's own button, pressed again, asks again, and sends nothing.
    await page.click('#trade_confirmbtn');
    await page.waitForTimeout(500);
    expect(scene.steamPosts).toEqual(['/tradeoffer/new/send']);
    expect(stub.reports).toEqual([]);
    expect(await byHand()).toEqual({ type: 'floatline/by-hand-allowed', allowed: false });

    const popup = await openPopup(context, extensionId);
    const row = popup.locator(`[data-order="${STUB_ORDERS.toSend}"]`);
    await expect(row).toContainText('An offer for this sale may be out already.');
    await expect(row.getByRole('button', { name: 'Open offers' })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Open in Steam' })).toHaveCount(0);
  });

  test('Steam’s own Make Offer still sends, once, where it holds itself back after the first press', async ({
    context,
    scene,
    stub,
  }) => {
    scene.tradeOffer = scene.tradeOffer.replace(
      'if (g_bConfirmPending) return;',
      'if (g_bConfirmPending) return; g_bConfirmPending = true;',
    );
    await pairFromSite(context);
    const page = await context.newPage();
    await page.goto(STUB_TRADE_URL);
    const panel = page.locator('#floatline-trade-offer-panel');
    await expect(panel.locator('[data-check="item"]')).toHaveAttribute('data-state', 'pass');
    await page.click('#you_notready');
    await page.click('#trade_confirmbtn');
    await expect(panel.getByText(/Offer sent and reported to Floatline/)).toBeVisible();
    expect(scene.steamPosts).toEqual(['/tradeoffer/new/send']);
    expect(stub.reports).toHaveLength(1);
  });

  test('Steam’s own page is told what came of each press, and closes its dialog, sent or not', async ({
    context,
    scene,
    steam,
  }) => {
    // Steam's button opens a dialog, and chains on the send to say what came of it and to close it.
    scene.tradeOffer = scene.tradeOffer.replace(
      '        GTradeStateManager.ConfirmTradeOffer();',
      `var dialog = document.body.dataset;
        dialog.open = String(Number(dialog.open || 0) + 1);
        GTradeStateManager.ConfirmTradeOffer()
          .done(function (data) { dialog.said = 'Sent ' + data.tradeofferid; })
          .fail(function (request) { dialog.said = JSON.parse(request.responseText).strError; })
          .always(function () { dialog.open = String(Number(dialog.open) - 1); });`,
    );
    const errors: string[] = [];
    context.on('weberror', (error) => errors.push(error.error().message));
    await signInToSteam(context, steam);
    await pairFromSite(context);
    const page = await context.newPage();
    await page.goto(STUB_TRADE_URL);
    const body = page.locator('body');
    const panel = page.locator('#floatline-trade-offer-panel');
    await expect(panel.locator('[data-check="item"]')).toHaveAttribute('data-state', 'pass');
    await page.click('#you_notready');

    // A check fails: the message is not the sale's.
    await page.fill('#trade_offer_note', 'something else');
    await page.click('#trade_confirmbtn');
    await expect(body).toHaveAttribute('data-said', 'Not sent. The Floatline panel says why.');
    await expect(body).toHaveAttribute('data-open', '0');
    expect(scene.steamPosts).toEqual([]);

    // Steam refuses for its limit, then takes the next one.
    await page.fill('#trade_offer_note', 'Floatline sale FL-7K2M9Q');
    const limit = 'You have sent too many trade offers, or have too many outstanding trade offers.';
    scene.sendAnswer = { status: 500, body: { strError: limit } };
    await page.click('#trade_confirmbtn');
    await expect(body).toHaveAttribute('data-said', limit);
    await expect(body).toHaveAttribute('data-open', '0');
    scene.sendAnswer = {
      status: 200,
      body: { tradeofferid: '7300000009', needs_mobile_confirmation: true },
    };
    await page.evaluate(() => {
      Reflect.set(window, 'g_bConfirmPending', false);
    });
    await page.click('#trade_confirmbtn');
    await expect(body).toHaveAttribute('data-said', 'Sent 7300000009');
    await expect(body).toHaveAttribute('data-open', '0');
    expect(scene.steamPosts).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  test('where Steam cannot be read, the seller’s own word that no offer is there opens the way again', async ({
    context,
    extensionId,
    scene,
  }) => {
    // No sign-in cookie, and no page of Steam's with a token: nothing gives the extension a session.
    await pairFromSite(context);
    scene.sendAnswer = {
      status: 500,
      body: {
        strError: 'There was an error sending your trade offer.  Please try again later. (26)',
      },
    };
    const page = await context.newPage();
    await page.goto(STUB_TRADE_URL);
    const panel = page.locator('#floatline-trade-offer-panel');
    await expect(panel.locator('[data-check="item"]')).toHaveAttribute('data-state', 'pass');
    await panel.getByTestId('panel-send').click();
    await expect(panel.getByText(/may be out already/)).toBeVisible();
    await page.close();

    let popup = await openPopup(context, extensionId);
    const row = () => popup.locator(`[data-order="${STUB_ORDERS.toSend}"]`);
    const none = () => popup.getByTestId(`none-there-${STUB_ORDERS.toSend}`);
    await expect(row()).toContainText('may be out already');
    await expect(popup.getByTestId('trouble')).toContainText('Cannot read your Steam session');
    await expect(none()).toHaveCount(0);
    await fiveMinutesLater(popup);
    await popup.close();
    popup = await openPopup(context, extensionId);
    await expect(none()).toBeVisible();
    await expect(popup.getByTestId(`ask-seller-${STUB_ORDERS.toSend}`)).toContainText(
      'If you are wrong, the buyer gets a second offer.',
    );
    await expect(row().getByRole('button', { name: 'Open offers' })).toBeVisible();
    const opened = context.waitForEvent('page');
    await none().click();
    const again = (await opened).locator('#floatline-trade-offer-panel');
    await expect(again.getByTestId('panel-send')).toBeEnabled();
  });

  test('a page of Steam’s open since before the extension sent the offer sends no second one', async ({
    context,
    extensionId,
    scene,
    steam,
  }) => {
    await signInToSteam(context, steam);
    await pairFromSite(context);
    const page = await context.newPage();
    await page.goto(STUB_TRADE_URL);
    const panel = page.locator('#floatline-trade-offer-panel');
    await expect(panel.locator('[data-check="item"]')).toHaveAttribute('data-state', 'pass');

    let letGo: () => void = () => undefined;
    steam.holdSend = new Promise((resolve) => {
      letGo = resolve;
    });
    const popup = await openPopup(context, extensionId);
    await expect.poll(() => sends(steam)).toBe(1);
    await page.click('#you_notready');
    await page.click('#trade_confirmbtn');
    // The page waits for what comes of the extension's own send, and sends nothing meanwhile.
    await expect(panel.getByText('Sending the offer…')).toBeVisible();
    expect(scene.steamPosts).toEqual([]);
    letGo();
    await expect(panel.getByText(/may be out already/)).toBeVisible();
    await expect(popup.getByTestId('sale-view')).toHaveAttribute('data-stage', 'confirm');
    await page.click('#trade_confirmbtn');
    await page.waitForTimeout(500);
    expect(scene.steamPosts).toEqual([]);
    expect(sends(steam)).toBe(1);
  });

  test('a page of Steam’s opened while the extension is at the offer waits, and sends it once that came to nothing', async ({
    context,
    extensionId,
    scene,
    steam,
  }) => {
    await signInToSteam(context, steam);
    await pairFromSite(context);
    steam.send = 'refuse';
    let letGo: () => void = () => undefined;
    steam.holdSend = new Promise((resolve) => {
      letGo = resolve;
    });
    await openPopup(context, extensionId);
    await expect.poll(() => sends(steam)).toBe(1);
    const page = await context.newPage();
    await page.goto(STUB_TRADE_URL);
    const panel = page.locator('#floatline-trade-offer-panel');
    await expect(panel.getByText('The extension is at this offer now.')).toBeVisible();
    await expect(panel.getByTestId('panel-send')).toHaveCount(0);
    await page.click('#you_notready');
    await page.click('#trade_confirmbtn');
    await page.waitForTimeout(500);
    expect(scene.steamPosts).toEqual([]);

    letGo();
    // Nobody loads the page again: it asks by itself, and is made ready.
    await expect(panel.locator('[data-check="item"]')).toHaveAttribute('data-state', 'pass');
    scene.sendAnswer = {
      status: 200,
      body: { tradeofferid: '7300000009', needs_mobile_confirmation: true },
    };
    await panel.getByTestId('panel-send').click();
    await expect(panel.getByText(/Offer sent and reported/)).toBeVisible();
    expect(scene.steamPosts).toEqual(['/tradeoffer/new/send']);
    expect(sends(steam)).toBe(1);
  });

  test('a page of Steam’s keeps saying that the offer went out, though it had asked about another try before', async ({
    context,
    extensionId,
    scene,
    steam,
  }) => {
    await signInToSteam(context, steam);
    await pairFromSite(context);
    // Steam refused the extension's own send: the next is the seller's.
    steam.send = 'refuse';
    const popup = await openPopup(context, extensionId);
    await expect.poll(() => sends(steam)).toBe(1);
    await followEnds(popup);
    await fiveMinutesLater(popup);
    const page = await context.newPage();
    await page.goto(STUB_TRADE_URL);
    const panel = page.locator('#floatline-trade-offer-panel');
    await expect(panel.locator('[data-check="item"]')).toHaveAttribute('data-state', 'pass');

    // Pressed in the popup, which Steam is slow with, and on the page: that one waits, and asks again.
    let letGo: () => void = () => undefined;
    steam.holdSend = new Promise((resolve) => {
      letGo = resolve;
    });
    await popup.getByTestId(`send-${STUB_ORDERS.toSend}`).click();
    await expect.poll(() => sends(steam)).toBe(2);
    await panel.getByTestId('panel-send').click();
    await expect(panel.getByText('This offer is being sent right now.')).toBeVisible();
    letGo();
    await followEnds(popup);
    // Steam refused that one too, so the seller sends it on Steam's page after all.
    scene.sendAnswer = {
      status: 200,
      body: { tradeofferid: '7300000009', needs_mobile_confirmation: true },
    };
    await page.click('#trade_confirmbtn');
    await expect(panel.getByText(/Offer sent and reported/)).toBeVisible();
    await page.waitForTimeout(2_500);
    await expect(panel.getByText(/Offer sent and reported/)).toBeVisible();
    expect(scene.steamPosts).toEqual(['/tradeoffer/new/send']);
  });

  test('“being sent right now” goes with the offer, once it is out', async ({
    context,
    extensionId,
    steam,
  }) => {
    await signInToSteam(context, steam);
    await pairFromSite(context);
    steam.send = 'refuse';
    const popup = await openPopup(context, extensionId);
    await expect.poll(() => sends(steam)).toBe(1);
    await followEnds(popup);
    await fiveMinutesLater(popup);
    steam.send = 'ok';
    let letGo: () => void = () => undefined;
    steam.holdSend = new Promise((resolve) => {
      letGo = resolve;
    });
    // The seller pressed on Floatline first, and then here.
    const site = await context.newPage();
    await site.goto(`${SITE}/list`);
    const answer = sendFromSite(site, STUB_ORDERS.toSend);
    await expect.poll(() => sends(steam)).toBe(2);
    await popup.getByTestId(`open-${STUB_ORDERS.toSend}`).click();
    await popup.getByTestId('sale-send').click();
    const notice = popup.getByTestId('popup-notice');
    await expect(notice).toContainText('This offer is being sent right now.');
    letGo();
    expect(await answer).toMatchObject({ type: 'floatline/offer-sent' });
    await expect(popup.getByTestId('sale-view')).toHaveAttribute('data-stage', 'confirm');
    await expect(notice).toHaveCount(0);
  });

  test('what Steam said of a send stays while Floatline cannot say where the sale stands', async ({
    context,
    extensionId,
    stub,
    steam,
  }) => {
    await signInToSteam(context, steam);
    await pairFromSite(context);
    steam.send = 'refuse';
    const popup = await openPopup(context, extensionId);
    await expect.poll(() => sends(steam)).toBe(1);
    await followEnds(popup);
    await fiveMinutesLater(popup);
    await popup.getByTestId(`send-${STUB_ORDERS.toSend}`).click();
    const notice = popup.getByTestId('popup-notice');
    await expect(notice).toContainText('too many trade offers');
    const { popup: said } = stub;
    // An answer the extension cannot read, and the popup asks again as the worker writes something.
    Reflect.set(stub, 'popup', null);
    const drawnAnew = (at: number) =>
      popup.evaluate((value) => chrome.storage.session.set({ steamSight: { value } }), at);
    await drawnAnew(1);
    await expect(popup.locator('[data-view="no-answer"]')).toBeVisible();
    await expect(notice).toContainText('too many trade offers');
    stub.popup = said;
    await drawnAnew(2);
    await expect(popup.getByTestId('overview')).toBeVisible();
    await expect(notice).toContainText('too many trade offers');
  });

  test('every sale stays in reach under a long notice, in a wide font too', async ({
    context,
    extensionId,
    steam,
  }) => {
    await signInToSteam(context, steam);
    await pairFromSite(context);
    steam.send = 'refuse';
    steam.cancel = 'refuse';
    const popup = await openPopup(context, extensionId);
    await expect.poll(() => sends(steam)).toBe(1);
    await followEnds(popup);
    await fiveMinutesLater(popup);
    // Paused, and Send pressed: Steam refuses in its own words. Wider than any font a computer has for the popup's own.
    await popup.getByTestId('settings-toggle').click();
    await popup.getByTestId('pause').click();
    await popup.getByTestId('settings-toggle').click();
    await popup.addStyleTag({ content: '* { letter-spacing: 0.14em !important; }' });
    const send = popup.getByTestId(`send-${STUB_ORDERS.toSend}`);
    await send.click();
    await expect.poll(() => sends(steam)).toBe(2);
    await expect(popup.getByTestId('popup-notice')).toContainText('too many trade offers');
    await expect(popup.getByTestId('paused')).toBeVisible();
    for (const button of [send, popup.getByTestId(`cancel-${STUB_ORDERS.cancel}`)]) {
      await button.scrollIntoViewIfNeeded();
      await expect(button).toBeInViewport({ ratio: 0.95 });
      await button.click({ trial: true });
    }
  });

  test('a press the browser stopped the extension in the middle of is over: the popup says so, and offers it again', async ({
    context,
    extensionId,
    steam,
  }) => {
    await signInToSteam(context, steam);
    await pairFromSite(context);
    steam.holdSend = new Promise(() => undefined);
    const popup = await openPopup(context, extensionId);
    await expect.poll(() => sends(steam)).toBe(1);
    await popup.getByTestId('sale-send').click();
    const waits = popup.getByRole('button', { name: 'Sending' });
    await expect(waits).toBeDisabled();
    await stopSettledWorker(context);
    await expect(popup.getByTestId('popup-notice')).toContainText('The extension did not finish.');
    await expect(waits).toHaveCount(0);
    // The sale was shown by itself only while nothing was wrong with it: its row says what may be.
    await expect(popup.locator(`[data-order="${STUB_ORDERS.toSend}"]`)).toContainText(
      'may be out already',
    );
    expect(sends(steam)).toBe(1);
  });

  test('paused in the settings it sends nothing, its button says so, and Resume sends what waited', async ({
    context,
    extensionId,
    stub,
    steam,
  }) => {
    const { salesToFollow, popup: selling } = stub;
    stub.salesToFollow = [];
    stub.popup = { ...selling, sales: [] };
    await signInToSteam(context, steam);
    await pairFromSite(context);
    const popup = await openPopup(context, extensionId);
    await popup.getByTestId('settings-toggle').click();
    await popup.getByTestId('pause').click();
    await expect(popup.getByTestId('pause')).toHaveText('Resume sending');
    const button = () =>
      popup.evaluate(async () => [
        await chrome.action.getBadgeText({}),
        await chrome.action.getTitle({}),
      ]);
    await expect.poll(button).toEqual(['II', 'You paused sending']);

    stub.salesToFollow = salesToFollow;
    stub.popup = selling;
    await popup.getByTestId('settings-toggle').click();
    await popup.reload();
    await followEnds(popup);
    await expect(popup.getByTestId('sale-view')).toContainText('You paused sending until');
    expect(sends(steam)).toBe(0);
    await popup.getByTestId('back').click();
    await popup.getByTestId('resume').click();
    await expect.poll(() => sends(steam)).toBe(1);
    await expect(popup.getByTestId('paused')).toHaveCount(0);
    await expect.poll(button).toEqual(['2', '2 offers to send or confirm']);
    const told = () =>
      popup.evaluate(
        () =>
          new Promise<string[]>((resolve) => {
            chrome.notifications.getAll((all) => {
              resolve(Object.keys(all).sort());
            });
          }),
      );
    await expect.poll(told).toContain('confirm:FL-7K2M9Q');
  });

  test('a lost answer and a browser restart never make a second offer', async ({
    scene,
    stub,
    steam,
  }) => {
    steam.send = 'lose';
    const profile = mkdtempSync(join(tmpdir(), 'floatline-lost-'));
    const first = await launchBrowser(profile, scene);
    await signInToSteam(first, steam);
    await pairFromSite(first);
    const site = await first.newPage();
    await site.goto(`${SITE}/sell`);
    expect(await sendFromSite(site, STUB_ORDERS.toSend)).toEqual({
      type: 'floatline/offer-failed',
      reason: 'already_sending',
    });
    await first.close();
    steam.send = 'ok';

    const again = await launchBrowser(profile, scene);
    await signInToSteam(again, steam);
    try {
      const page = await again.newPage();
      await page.goto(`${SITE}/sell`);
      // The worker looks first, finds the offer Steam made, and reports that one.
      expect(await sendFromSite(page, STUB_ORDERS.toSend)).toEqual({
        type: 'floatline/offer-sent',
        tradeOfferId: '7300000100',
        confirmation: 'mobile',
      });
      expect(sends(steam)).toBe(1);
      expect(stub.reports.map((report) => report.body.tradeOfferId)).toEqual(['7300000100']);
    } finally {
      await again.close();
    }
  });

  test('an offer not accepted in time is canceled at Steam by itself, and Floatline is told', async ({
    context,
    extensionId,
    stub,
    steam,
  }) => {
    await signInToSteam(context, steam);
    await pairFromSite(context);
    await openPopup(context, extensionId);
    await expect.poll(() => stub.cancelled).toEqual([STUB_ORDERS.cancel]);
    const post = steam.requests.find((request) => request.path.endsWith('/cancel'));
    expect(post?.path).toBe('/tradeoffer/7300000002/cancel');
    expect(post?.headers.referer).toBe(
      `http://127.0.0.1:${String(STEAM_COMMUNITY_PORT)}/my/tradeoffers/sent/`,
    );
    // Steam's own origin, not the extension's, which Steam refuses.
    expect(post?.headers.origin).toBe(`http://127.0.0.1:${String(STEAM_COMMUNITY_PORT)}`);
  });

  test('while the seller has something for sale: Steam’s page opens behind their tab when its day is over, Floatline gets the next token, and the page closes', async ({
    context,
    stub,
    steam,
  }) => {
    const ended = fakeToken(STUB_SELLER_STEAM_ID, { exp: 1_795_086_400 });
    steam.accessToken = ended;
    await signInToSteam(context, steam);
    endSession(steam, STEAM_SIGN_IN);
    stub.salesToFollow = [];
    stub.popup = {
      ...stub.popup,
      steam: { state: 'waiting', since: new Date().toISOString(), hidden: false },
    };
    stub.steamSaysOf = (token) => (token === steam.accessToken ? 'taken' : 'refused');
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await worker.evaluate(() => {
      Reflect.set(globalThis, 'opened', []);
      chrome.tabs.onCreated.addListener((tab) => {
        const opened: unknown = Reflect.get(globalThis, 'opened');
        if (Array.isArray(opened)) opened.push(tab.active);
      });
    });
    const front = await context.newPage();
    await front.goto(`${SITE}/`);
    await pairFromSite(context);

    const sent = () =>
      stub.steamSignIns.map((said) => (said.account === 'seller' ? said.token : 'somebody else'));
    await expect.poll(sent, { timeout: 25_000 }).toEqual([steam.accessToken]);
    expect(steam.accessToken).not.toBe(ended);
    const steamTabs = () =>
      context.pages().filter((page) => page.url().includes(`:${String(STEAM_COMMUNITY_PORT)}/`))
        .length;
    await expect.poll(steamTabs).toBe(0);
    // The two pages of this test opened in front, and Steam's behind.
    const opened = await worker.evaluate(() => Reflect.get(globalThis, 'opened') as unknown);
    expect(opened).toEqual([expect.any(Boolean), expect.any(Boolean), false]);
    expect(steam.requests.filter((request) => request.path === '/login/settoken')).toHaveLength(1);
    // What left is the token alone, in the one request made for it.
    const carrying = stub.requests.filter(
      (request) =>
        request.body?.includes(steam.accessToken) === true || request.body?.includes(ended),
    );
    expect(new Set(carrying.map((request) => `${request.method} ${request.path}`))).toEqual(
      new Set(['PUT /api/v1/extension/steam-sign-in']),
    );
    expect(JSON.stringify(stub.requests)).not.toContain(FAKE_SESSION_ID);
  });

  test('an hour before the token ends: Steam’s sign-in makes the next one behind the seller’s tab, and Floatline has it while the old one is good', async ({
    context,
    stub,
    steam,
  }) => {
    const inHalfAnHour = Math.floor(Date.now() / 1000) + 1_800;
    const today = fakeToken(STUB_SELLER_STEAM_ID, { exp: inHalfAnHour });
    steam.accessToken = today;
    await signInToSteam(context, steam);
    stub.salesToFollow = [];
    stub.popup = {
      ...{ ...stub.popup, sales: [] },
      steam: { state: 'waiting', since: new Date().toISOString(), hidden: false },
    };
    await pairFromSite(context);
    const sent = () =>
      stub.steamSignIns.map((said) => (said.account === 'seller' ? said.token : 'somebody else'));
    await expect.poll(sent).toEqual([today]);

    const tomorrow = fakeToken(STUB_SELLER_STEAM_ID, { jti: 'the next day' });
    steam.accessToken = tomorrow;
    const site = await context.newPage();
    await site.goto(`${SITE}/market`);
    await site.evaluate((id) => {
      void chrome.runtime.sendMessage(id, { type: 'floatline/look', version: 1 });
    }, DEVELOPMENT_EXTENSION_ID);
    await expect.poll(sent, { timeout: 10_000 }).toEqual([today, tomorrow]);
    expect(steam.requests.map(({ path }) => path)).toContain('/jwt/refresh');
    const steamTabs = () =>
      context.pages().filter((page) => page.url().includes(`:${String(STEAM_COMMUNITY_PORT)}/`))
        .length;
    await expect.poll(steamTabs).toBe(0);
  });

  test('Steam’s session id and cookie, and while Floatline asks for none its token, reach no API request, no storage and no Steam page', async ({
    context,
    extensionId,
    stub,
    steam,
  }) => {
    await signInToSteam(context, steam);
    await pairFromSite(context);
    const popup = await openPopup(context, extensionId);
    await expect(popup.getByTestId('sale-view')).toHaveAttribute('data-stage', 'confirm');
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const stored = await worker.evaluate(async () => {
      const local = await chrome.storage.local.get(null);
      const session = await chrome.storage.session.get(null);
      const databases = await indexedDB.databases();
      const secrets = await new Promise<unknown>((resolve) => {
        const opening = indexedDB.open('floatline-extension', 1);
        opening.onsuccess = () => {
          const reading = opening.result.transaction('secrets').objectStore('secrets').getAll();
          reading.onsuccess = () => {
            resolve(reading.result);
          };
        };
      });
      return JSON.stringify({ local, session, databases, secrets });
    });
    const steamPage = await context.newPage();
    await steamPage.goto('https://steamcommunity.com/id/someone/inventory/');
    await steamPage.locator('#floatline-inventory-bar').waitFor();
    const pageText = await steamPage.content();
    const apiText = JSON.stringify(stub.requests);
    for (const secret of [FAKE_ACCESS_TOKEN, FAKE_SESSION_ID, COOKIE_VALUE]) {
      expect(stored).not.toContain(secret);
      expect(apiText).not.toContain(secret);
      expect(pageText).not.toContain(secret);
      expect(await popup.content()).not.toContain(secret);
    }
    expect(stub.requests.every((request) => request.headers.cookie === undefined)).toBe(true);
    expect(extensionId).toBe(DEVELOPMENT_EXTENSION_ID);
  });
});

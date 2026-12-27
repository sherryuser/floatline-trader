import { DEVELOPMENT_EXTENSION_ID } from '../src/manifest.ts';
import { STUB_ORDERS, STUB_TRADE_URL } from '../src/api/stub.ts';
import { SITE_PATHS } from '../src/site-paths.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import {
  expect,
  fixture,
  launchBrowser,
  openPopup,
  pairFromSite,
  signInToSteam,
  SITE,
  stopSettledWorker,
  test,
} from './support/harness.ts';
import { signInAs } from '../test/support/fake-steam.ts';

/** What a script in Steam's page would post to pass for the agent saying Steam sent an offer. */
function forgeSent(tradeOfferId: string): void {
  window.postMessage(
    {
      channel: 'floatline-extension-trade-offer',
      to: 'panel',
      message: {
        kind: 'sent',
        tradeOfferId,
        confirmation: 'none',
        observation: {
          partnerSteamId: '76561202254765729',
          partnerName: 'Buyer Two',
          mine: [{ appid: 730, contextid: '2', assetid: '41000000017', amount: 1 }],
          theirs: [],
          myCurrencies: 0,
          theirCurrencies: 0,
          message: 'Floatline sale FL-7K2M9Q',
          holdDaysMine: 0,
          holdDaysTheirs: 0,
        },
      },
    },
    location.origin,
  );
}

/**
 * Everything the extension's content-script world on a Steam inventory page can reach, swept the
 * moment that world is created: the extension's storage, the page origin's IndexedDB, local and
 * session storage.
 */
async function sweepFromIsolatedWorld(context: BrowserContext, page: Page): Promise<string> {
  const cdp = await context.newCDPSession(page);
  const created = new Promise<number>((resolve) => {
    cdp.on('Runtime.executionContextCreated', (event) => {
      if (event.context.name === 'Floatline Trader (development)') resolve(event.context.id);
    });
  });
  await cdp.send('Runtime.enable');
  const navigating = page.goto('https://steamcommunity.com/id/someone/inventory/');
  const contextId = await created;
  const answer = await cdp.send('Runtime.evaluate', {
    contextId,
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => {
      const found = [];
      for (const area of ['local', 'session']) {
        try {
          found.push(area + ' ' + JSON.stringify(await chrome.storage[area].get(null)));
        } catch (error) {
          found.push(area + ' refused');
        }
      }
      found.push('indexedDB ' + JSON.stringify(await indexedDB.databases()));
      found.push('localStorage ' + JSON.stringify({ ...localStorage }));
      found.push('sessionStorage ' + JSON.stringify({ ...sessionStorage }));
      return found.join(' | ');
    })()`,
  });
  await navigating;
  const value: unknown = answer.result.value;
  return String(value);
}

const INVENTORY = 'https://steamcommunity.com/id/someone/inventory/';
const SENT_OFFERS = 'https://steamcommunity.com/id/someone/tradeoffers/sent/';

test.describe('the extension in a browser', () => {
  test('loads with its fixed development id and opens the welcome page once', async ({
    context,
    extensionId,
  }) => {
    expect(extensionId).toBe(DEVELOPMENT_EXTENSION_ID);
    await expect
      .poll(() => context.pages().some((page) => page.url().endsWith('/welcome.html')))
      .toBe(true);
  });

  test('pairs from the site, then reads the popup through the API with a real fetch', async ({
    context,
    extensionId,
    stub,
    steam,
  }) => {
    await signInToSteam(context, steam);
    await pairFromSite(context);
    const popup = await openPopup(context, extensionId);
    // The newest sale to send shows first, by itself.
    await expect(popup.getByTestId('sale-view')).toBeVisible();
    await expect(popup.getByText('$470.88')).toBeVisible();
    await popup.reload();
    await expect(popup.getByTestId('balance')).toHaveText('$249.17');
    await expect(popup.getByText('Trades in progress · 4')).toBeVisible();

    const calls = stub.requests.filter((request) => request.path.startsWith('/api/v1/extension/'));
    expect(calls.map((request) => `${request.method} ${request.path}`)).toContain(
      'GET /api/v1/extension/popup',
    );
    // Only the service worker called, from the extension's own origin, and never a preflight.
    // Chrome sends the extension's origin on its writes; its reads carry none, or that one.
    for (const request of calls) {
      if (request.method === 'POST' || request.headers.origin !== undefined) {
        expect(request.headers.origin).toBe(`chrome-extension://${DEVELOPMENT_EXTENSION_ID}`);
      }
    }
    expect(calls.some((request) => request.method === 'OPTIONS')).toBe(false);
    expect(calls.every((request) => request.headers.cookie === undefined)).toBe(true);
  });

  test('pairs from the site within its six seconds right after the service worker was stopped', async ({
    context,
    steam,
  }) => {
    await signInToSteam(context, steam);
    const stillStopped = await stopSettledWorker(context);
    const page = await context.newPage();
    await page.goto(`${SITE}${SITE_PATHS.accountPairing}`);
    // Nothing has started the worker again: the site's message is what wakes it, as when Chrome
    // has put an idle worker to sleep.
    expect(stillStopped()).toBe(true);
    await page.click('#pair');
    const result = page.locator('#result');
    await expect(result).toHaveText(
      '{"type":"floatline/paired","tokenId":"7f0c2b1e-4d5a-4c3b-9a8e-1f2d3c4b5a69"}',
      { timeout: 6000 },
    );
    expect(Number(await result.getAttribute('data-ms'))).toBeLessThan(6000);
  });

  test('pairs with a typed code, upper-casing it and dropping hyphens, and says why a code is refused', async ({
    context,
    extensionId,
    steam,
  }) => {
    await signInToSteam(context, steam);
    const popup = await openPopup(context, extensionId);
    await popup.getByText('Type a code instead').click();
    const code = popup.getByLabel('Pairing code');
    await code.fill('k7m3-pq2o');
    await popup.getByRole('button', { name: 'Link' }).click();
    await expect(popup.getByRole('alert')).toHaveText(
      'A code is 8 characters: the digits 2 to 9 and the letters A to Z without I, L and O.',
    );
    await code.fill('ABCD-EFGH');
    await popup.getByRole('button', { name: 'Link' }).click();
    await expect(popup.getByRole('alert')).toContainText('That code is not valid.');
    await popup.getByLabel('Pairing code').fill('k7m3-pq2w');
    // The offer goes by itself once the popup follows: the pairing is what is looked at here.
    await popup.getByRole('button', { name: 'Link' }).click();
    await expect(
      popup.getByText('Same Steam account as Floatline').or(popup.getByTestId('sale-view')),
    ).toBeVisible();
  });

  test('a browser where Steam is signed out uses no code, and says what is needed', async ({
    context,
    extensionId,
    stub,
  }) => {
    const popup = await openPopup(context, extensionId);
    await popup.getByText('Type a code instead').click();
    await popup.getByLabel('Pairing code').fill('k7m3-pq2w');
    await popup.getByRole('button', { name: 'Link' }).click();
    await expect(popup.getByRole('alert')).toContainText('Steam is signed out in this browser.');
    expect(stub.requests).toEqual([]);
    expect(stub.pairingCodes.size).toBe(1);
  });

  test('disconnects from the settings: the token ends on Floatline’s side and is forgotten', async ({
    context,
    extensionId,
    stub,
  }) => {
    await pairFromSite(context);
    expect(stub.tokens.size).toBe(1);
    const popup = await openPopup(context, extensionId);
    await popup.getByTestId('settings-toggle').click();
    await popup.getByRole('button', { name: 'Unlink' }).click();
    await expect(popup.getByText('Link your Floatline account')).toBeVisible();
    expect(stub.tokens.size).toBe(0);
    await expect(popup.getByTestId('disconnect-unconfirmed')).toHaveCount(0);
  });

  test('the popup’s instructions are read whole at its width, wrapping rather than cut off', async ({
    context,
    extensionId,
    steam,
  }) => {
    await pairFromSite(context);
    const popup = await openPopup(context, extensionId);
    signInAs(steam, '76561202254765732');
    await signInToSteam(context, steam);
    await popup.reload();
    await popup.getByTestId('trouble').waitFor();
    for (const text of [
      'Not accepted in time. Cancel the offer.',
      'Floatline is linked to Player One, but Steam in this browser uses another account. We can’t send offers for your sales.',
    ]) {
      const line = popup.locator('.popup-sale-sub, .popup-card-text', { hasText: text });
      await expect(line).toHaveText(text);
      const clipped = await line.evaluate(
        (element) =>
          element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight,
      );
      expect(clipped).toBe(false);
      const box = await line.boundingBox();
      expect(box === null ? 0 : box.x + box.width).toBeLessThanOrEqual(380);
    }
  });

  test('asks nobody for anything on Steam’s pages, and draws figures in its own bundled Geist Mono', async ({
    context,
  }) => {
    await pairFromSite(context);
    const steam = await context.newPage();
    const asked: string[] = [];
    steam.on('request', (request) => asked.push(request.url()));
    await steam.goto('https://steamcommunity.com/id/someone/inventory/');
    await steam.locator('#floatline-inventory-bar').waitFor();
    await steam.waitForTimeout(500);
    expect(await steam.locator('link[rel="stylesheet"]').count()).toBe(0);
    const hosts = new Set(asked.map((url) => new URL(url).hostname));
    // Steam's own page and the item pictures it shows; nothing of the extension's.
    expect([...hosts].sort()).toEqual(['images.floatline.test', 'steamcommunity.com']);
    const faces = await steam.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts]
        .filter((face) => face.family.replaceAll('"', '') === 'Geist Mono')
        .map((face) => `${face.weight} ${face.status}`);
    });
    expect(faces.sort()).toEqual(['400 loaded', '500 loaded', '600 loaded']);
    expect(await steam.evaluate(() => document.fonts.check('600 12px "Geist Mono"'))).toBe(true);
  });

  test('content scripts reach no storage that holds the token, and cannot read the extension’s own', async ({
    context,
  }) => {
    await pairFromSite(context);
    const steam = await context.newPage();
    const found = await sweepFromIsolatedWorld(context, steam);
    await steam.locator('#floatline-inventory-bar').waitFor();
    expect(found).not.toContain('flxe_');
    expect(found).not.toContain('floatline-extension');
    expect(found).toContain('local refused');
    expect(found).toContain('session refused');
  });

  test('stays paired across a browser restart, and a Steam page then finds no token anywhere', async ({
    scene,
    stub,
  }) => {
    const profile = mkdtempSync(join(tmpdir(), 'floatline-restart-'));
    const first = await launchBrowser(profile, scene);
    await pairFromSite(first);
    expect(stub.tokens.size).toBe(1);
    await first.close();

    const again = await launchBrowser(profile, scene);
    try {
      // A restored Steam tab's content script runs before anything wakes the worker: what it can
      // reach is swept the moment its world exists.
      const steam = await again.newPage();
      const found = await sweepFromIsolatedWorld(again, steam);
      expect(found).not.toContain('flxe_');
      expect(found).not.toContain('floatline-extension');
      const popup = await openPopup(again, DEVELOPMENT_EXTENSION_ID);
      await expect(popup.locator('.popup')).not.toHaveAttribute('data-view', 'linking');
      await expect(popup.getByText('Link your Floatline account')).toHaveCount(0);
    } finally {
      await again.close();
    }
  });

  test('a code from the site never replaces the connection the extension has', async ({
    context,
    stub,
    steam,
  }) => {
    await signInToSteam(context, steam);
    await pairFromSite(context);
    const tokens = [...stub.tokens];
    const site = await context.newPage();
    await site.goto(`${SITE}${SITE_PATHS.accountPairing}`);
    await site.click('#pair');
    await expect(site.locator('#result')).toHaveText(
      '{"type":"floatline/pair-failed","reason":"already_connected"}',
    );
    expect([...stub.tokens]).toEqual(tokens);
  });

  test('without a token the API is never asked for the seller’s data', async ({
    context,
    extensionId,
    stub,
  }) => {
    const popup = await openPopup(context, extensionId);
    await expect(popup.getByText('Link your Floatline account')).toBeVisible();
    expect(stub.requests).toEqual([]);
  });

  test('the way around: Steam’s own page gets the offer prepared, checked, sent and reported', async ({
    context,
    stub,
    scene,
  }) => {
    await pairFromSite(context);
    const steam = await context.newPage();
    await steam.goto(STUB_TRADE_URL);

    const panel = steam.locator('#floatline-trade-offer-panel');
    await expect(panel.getByText('Floatline sale FL-7K2M9Q', { exact: true })).toBeVisible();
    for (const check of ['partner', 'item', 'nothing_else', 'message', 'no_hold']) {
      await expect(panel.locator(`[data-check="${check}"]`)).toHaveAttribute('data-state', 'pass');
    }
    await expect(steam.locator('#your_slots #item730_2_41000000017')).toBeVisible();
    await expect(steam.locator('#trade_offer_note')).toHaveValue('Floatline sale FL-7K2M9Q');

    await panel.getByTestId('panel-send').click();
    await expect(
      panel.getByText(/Offer sent and reported to Floatline as FL-7K2M9Q/),
    ).toBeVisible();
    await expect(panel.getByText(/confirm it in the Steam Mobile app/)).toBeVisible();
    expect(scene.steamPosts).toEqual(['/tradeoffer/new/send']);
    expect(stub.reports).toEqual([
      {
        orderId: STUB_ORDERS.toSend,
        body: {
          tradeOfferId: '7300000009',
          partnerAccountId: 4_294_500_001,
          assetIds: ['41000000017'],
          confirmation: 'mobile',
        },
      },
    ]);
  });

  test('a failing check says which, and Steam’s own Make Offer sends nothing', async ({
    context,
    scene,
    stub,
  }) => {
    scene.tradeOffer = fixture('trade-offer').replace(
      'var g_daysTheirEscrow = 0;',
      'var g_daysTheirEscrow = 2;',
    );
    await pairFromSite(context);
    const steam = await context.newPage();
    await steam.goto(STUB_TRADE_URL);
    const panel = steam.locator('#floatline-trade-offer-panel');
    await expect(panel.locator('[data-check="no_hold"]')).toHaveAttribute('data-state', 'fail');
    await expect(panel.getByText(/Steam would hold this trade for 2 days/)).toBeVisible();
    await expect(panel.getByTestId('panel-send')).toBeDisabled();
    await expect(steam.locator('#your_slots #item730_2_41000000017')).toBeVisible();

    // The seller uses Steam's own buttons instead.
    await steam.click('#you_notready');
    await steam.click('#trade_confirmbtn');
    await expect(panel.getByText(/Nothing was sent: a check above failed/)).toBeVisible();
    expect(scene.steamPosts).toEqual([]);
    expect(stub.reports).toEqual([]);
  });

  test('an item added by hand fails the checks and blocks sending', async ({ context, scene }) => {
    await pairFromSite(context);
    const steam = await context.newPage();
    await steam.goto(STUB_TRADE_URL);
    const panel = steam.locator('#floatline-trade-offer-panel');
    await expect(panel.locator('[data-check="item"]')).toHaveAttribute('data-state', 'pass');
    await steam.evaluate(() => {
      const extra = document.getElementById('item730_2_41000000025');
      const move: unknown = Reflect.get(window, 'MoveItemToTrade');
      if (typeof move === 'function') Reflect.apply(move, window, [extra]);
    });
    await expect(panel.locator('[data-check="nothing_else"]')).toHaveAttribute(
      'data-state',
      'fail',
    );
    await steam.click('#you_notready');
    await steam.click('#trade_confirmbtn');
    await expect(panel.getByText(/Nothing was sent/)).toBeVisible();
    expect(scene.steamPosts).toEqual([]);
  });

  test('an offer Steam’s page claims was sent, without the seller’s click, is not reported', async ({
    context,
    stub,
  }) => {
    await pairFromSite(context);
    const steam = await context.newPage();
    await steam.goto(STUB_TRADE_URL);
    const panel = steam.locator('#floatline-trade-offer-panel');
    await expect(panel.locator('[data-check="item"]')).toHaveAttribute('data-state', 'pass');
    // Another script in the page imitates the agent's word that Steam sent an offer.
    await steam.evaluate(forgeSent, '7300000099');
    await expect(
      panel.getByText(/not after your own click on Send offer or Make Offer/),
    ).toBeVisible();
    expect(stub.reports).toEqual([]);
  });

  test('known limit, accepted because every report is a claim Floatline checks itself: a page script riding the seller’s real Make Offer click and answering first is reported, once', async ({
    context,
    stub,
  }) => {
    await pairFromSite(context);
    const steam = await context.newPage();
    await steam.goto(STUB_TRADE_URL);
    const panel = steam.locator('#floatline-trade-offer-panel');
    await expect(panel.locator('[data-check="item"]')).toHaveAttribute('data-state', 'pass');
    // A page script that waits for the send the seller's real click let go, and answers before Steam.
    await steam.evaluate(() => {
      window.addEventListener('message', (event: MessageEvent<unknown>) => {
        const { data } = event;
        const inner: unknown =
          typeof data === 'object' && data !== null ? Reflect.get(data, 'message') : null;
        if (typeof inner !== 'object' || inner === null) return;
        if (Reflect.get(inner, 'kind') !== 'go') return;
        window.postMessage(
          {
            channel: 'floatline-extension-trade-offer',
            to: 'panel',
            message: {
              kind: 'sent',
              tradeOfferId: '7300000097',
              confirmation: 'none',
              observation: {
                partnerSteamId: '76561202254765729',
                partnerName: 'Buyer Two',
                mine: [{ appid: 730, contextid: '2', assetid: '41000000017', amount: 1 }],
                theirs: [],
                myCurrencies: 0,
                theirCurrencies: 0,
                message: 'Floatline sale FL-7K2M9Q',
                holdDaysMine: 0,
                holdDaysTheirs: 0,
              },
            },
          },
          location.origin,
        );
      });
    });
    await steam.click('#you_notready');
    await steam.click('#trade_confirmbtn');
    // The ridden click's false report goes out; Steam's true answer after it finds the click
    // spent, so it is not reported as well. One false report per real click, and no more.
    await expect
      .poll(() => stub.reports.map((report) => report.body.tradeOfferId))
      .toEqual(['7300000097']);
    await expect(steam.locator('#fixture_result')).toHaveText('Trade offer sent');
    await steam.waitForTimeout(500);
    expect(stub.reports).toHaveLength(1);
  });

  test('an offer Steam’s page claims was cancelled, without the seller’s click, is not reported', async ({
    context,
    stub,
  }) => {
    await pairFromSite(context);
    const steam = await context.newPage();
    await steam.goto(SENT_OFFERS);
    const box = steam.locator('#floatline-cancel-7300000002');
    await expect(box.getByTestId('cancel-offer')).toBeVisible();
    await steam.evaluate(() => {
      window.postMessage(
        {
          channel: 'floatline-extension-sent-offers',
          to: 'panel',
          message: { kind: 'cancelled', tradeOfferId: '7300000002' },
        },
        location.origin,
      );
    });
    await expect(box.getByText(/not after your own click/)).toBeVisible();
    expect(stub.cancelled).toEqual([]);
  });

  test('a trade offer page that is no Floatline sale is left alone', async ({ context }) => {
    await pairFromSite(context);
    const steam = await context.newPage();
    await steam.goto(
      'https://steamcommunity.com/tradeoffer/new/?partner=4294500010&token=Zz9Yy8Xx',
    );
    await expect(steam.locator('#trade_confirmbtn')).toBeVisible();
    await steam.waitForTimeout(1500);
    await expect(steam.locator('#floatline-trade-offer-panel')).toHaveCount(0);
    await expect(steam.locator('#trade_offer_note')).toHaveValue('');
  });

  test('when Steam’s words rule the offer out, nothing is reported', async ({
    context,
    scene,
    stub,
  }) => {
    scene.sendAnswer = {
      status: 500,
      body: {
        strError:
          'You have sent too many trade offers, or have too many outstanding trade offers with Buyer Two.',
      },
    };
    await pairFromSite(context);
    const steam = await context.newPage();
    await steam.goto(STUB_TRADE_URL);
    const panel = steam.locator('#floatline-trade-offer-panel');
    await expect(panel.locator('[data-check="item"]')).toHaveAttribute('data-state', 'pass');
    await panel.getByTestId('panel-send').click();
    await expect(
      panel.getByText('Steam did not send the offer. Nothing was reported.'),
    ).toBeVisible();
    expect(stub.reports).toEqual([]);
  });

  test('cancels an offer the buyer did not accept with Steam’s own cancel, then tells Floatline', async ({
    context,
    scene,
    stub,
  }) => {
    await pairFromSite(context);
    const steam = await context.newPage();
    await steam.goto(SENT_OFFERS);
    const box = steam.locator('#floatline-cancel-7300000002');
    await expect(box.getByText(/cancel this offer/)).toBeVisible();
    await expect(
      steam
        .locator('#floatline-confirm-7300000001')
        .getByText(/Steam still waits for you to confirm/),
    ).toBeVisible();
    await expect(steam.locator('[id^="floatline-"][id$="7300000003"]')).toHaveCount(0);

    await box.getByTestId('cancel-offer').click();
    // Steam asks in its own dialog; nothing happens until the seller agrees.
    await expect(steam.locator('#fixture_dialog')).toBeVisible();
    expect(scene.steamPosts).toEqual([]);
    await steam.click('#fixture_dialog_yes');
    await expect(
      box.getByText('Steam canceled the offer, and Floatline has been told.'),
    ).toBeVisible();
    expect(scene.steamPosts).toEqual(['/tradeoffer/7300000002/cancel']);
    expect(stub.cancelled).toEqual([STUB_ORDERS.cancel]);
  });

  test('when Steam does not cancel, nothing is reported', async ({ context, scene, stub }) => {
    scene.cancelStatus = 500;
    await pairFromSite(context);
    const steam = await context.newPage();
    await steam.goto(SENT_OFFERS);
    const box = steam.locator('#floatline-cancel-7300000002');
    await box.getByTestId('cancel-offer').click();
    await steam.click('#fixture_dialog_yes');
    await expect(
      box.getByText(/Steam did not cancel the offer, so nothing was reported/),
    ).toBeVisible();
    expect(stub.cancelled).toEqual([]);
  });

  test('shows float, price and tags on the seller’s own inventory, and a panel for the clicked copy', async ({
    context,
  }) => {
    await pairFromSite(context);
    const steam = await context.newPage();
    await steam.goto(INVENTORY);
    await expect(
      steam.locator('#floatline-inventory-bar').getByTestId('inventory-value'),
    ).toHaveText('$697.15');
    const listed = steam.locator('[id="730_2_41000000033"] .floatline-tile');
    await expect(listed).toContainText('Listed');
    await expect(listed).toContainText('$482.95');
    await expect(steam.locator('[id="730_2_41000000017"] .floatline-tile')).toContainText('Sold');
    // No answer, nothing drawn: a copy the API has no figures for, and one it does not know.
    await expect(steam.locator('[id="730_2_41000000041"] .floatline-tile-foot')).toHaveCount(0);
    await expect(steam.locator('[id="730_2_41000000099"] .floatline-tile')).toHaveCount(0);
    await expect(steam.locator('[id="730_16_42000000011"] .floatline-tile')).toHaveCount(0);

    await steam.click('[id="730_2_41000000025"]');
    const side = steam.locator('#floatline-inventory-side');
    await expect(side.getByText('Wild Lotus')).toBeVisible();
    await expect(side.getByRole('link', { name: 'List on Floatline · $214.20' })).toHaveAttribute(
      'href',
      'https://floatline.test/list',
    );
    await expect(side.getByRole('link', { name: 'Sell instantly' })).toHaveAttribute(
      'href',
      'https://floatline.test/instant-sell',
    );
  });

  test('keeps the panel’s top level with the tiles’ box, open or small, with our line over the tiles, a higher one and none', async ({
    context,
  }) => {
    await pairFromSite(context);
    const steam = await context.newPage();
    await steam.goto(INVENTORY);
    await steam.locator('[id="730_2_41000000033"] .floatline-tile').waitFor();
    await steam.click('[id="730_2_41000000025"]');
    const panel = steam.locator('.inventory_page_right #floatline-inventory-side aside');
    const top = async (of: Locator) => (await of.boundingBox())?.y ?? Number.NaN;
    const apart = async () => (await top(panel)) - (await top(steam.locator('#inventories')));
    const overTiles = async () =>
      (await top(steam.locator('#inventories'))) -
      (await top(steam.locator('.inventory_page_left')));

    await expect.poll(apart).toBeCloseTo(0, 1);
    expect(await overTiles()).toBeGreaterThan(20);
    await panel.getByRole('button').click();
    await expect(panel).toHaveAttribute('data-small', 'true');
    await expect.poll(apart).toBeCloseTo(0, 1);

    const line = steam.locator('#floatline-inventory-bar');
    await line.evaluate((host) => (host.style.paddingBottom = '30px'));
    await expect.poll(apart).toBeCloseTo(0, 1);
    expect(await overTiles()).toBeGreaterThan(50);
    await line.evaluate((host) => {
      host.remove();
    });
    await expect.poll(apart).toBeCloseTo(0, 1);
    expect(await overTiles()).toBeCloseTo(0, 1);
  });

  test('takes the panel away when an item it knows nothing of is pressed, and brings it back as it was left', async ({
    context,
  }) => {
    await pairFromSite(context);
    const steam = await context.newPage();
    await steam.goto(INVENTORY);
    await steam.locator('[id="730_2_41000000033"] .floatline-tile').waitFor();
    await steam.evaluate(() => {
      const other =
        '<div class="itemHolder"><div class="item app570 context2" id="570_2_7"></div></div>';
      document.querySelector('.inventory_page')?.insertAdjacentHTML('beforeend', other);
    });
    const panel = steam.locator('#floatline-inventory-side aside');
    await steam.click('[id="730_2_41000000025"]');
    await panel.getByRole('button', { name: 'Wild Lotus' }).click();
    await expect(panel).toHaveAttribute('data-small', 'true');

    for (const unknown of ['730_16_42000000011', '570_2_7']) {
      await steam.click(`[id="${unknown}"]`);
      await expect(panel).toHaveCount(0);
      await steam.click('[id="730_2_41000000033"]');
      await expect(panel).toContainText('AWP | Asiimov');
      await expect(panel).toHaveAttribute('data-small', 'true');
    }
  });

  test('folds the panel, and leaves no error behind, while the worker gives no answer', async ({
    context,
  }) => {
    await pairFromSite(context);
    const steam = await context.newPage();
    const inspector = await context.newCDPSession(steam);
    const worlds: number[] = [];
    const errors: string[] = [];
    inspector.on('Runtime.executionContextCreated', ({ context: world }) => {
      if (world.origin.startsWith('chrome-extension://')) worlds.push(world.id);
    });
    inspector.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      errors.push(exceptionDetails.exception?.description ?? exceptionDetails.text);
    });
    await inspector.send('Runtime.enable');
    await steam.goto(INVENTORY);
    await steam.locator('[id="730_2_41000000033"] .floatline-tile').waitFor();
    await steam.click('[id="730_2_41000000025"]');
    for (const contextId of worlds) {
      const expression =
        "chrome.runtime.sendMessage = () => Promise.reject(new Error('The worker is gone'))";
      await inspector.send('Runtime.evaluate', { contextId, expression }).catch(() => undefined);
    }
    const panel = steam.locator('#floatline-inventory-side aside');
    await panel.getByRole('button', { name: 'Wild Lotus' }).click();
    await expect(panel).toHaveAttribute('data-small', 'true');
    // The browser tells of a promise nobody caught after the turn it failed in.
    await steam.waitForTimeout(300);
    expect(worlds.length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  test('shows the panel in sight where Steam’s narrow page hides its column, and in the column again once there is one', async ({
    context,
  }) => {
    await pairFromSite(context);
    const steam = await context.newPage();
    await steam.setViewportSize({ width: 440, height: 500 });
    await steam.goto(INVENTORY);
    await steam.locator('[id="730_2_41000000033"] .floatline-tile').waitFor();
    await steam.click('[id="730_2_41000000025"]');
    const list = steam
      .locator('#floatline-inventory-side')
      .getByRole('link', { name: 'List on Floatline · $214.20' });
    await expect(list).toBeInViewport();
    await steam.setViewportSize({ width: 1280, height: 720 });
    await expect(steam.locator('.inventory_page_right #floatline-inventory-side')).toBeVisible();
    await expect(list).toBeInViewport();
  });

  test('draws nothing on someone else’s inventory', async ({ context, stub }) => {
    await pairFromSite(context);
    const steam = await context.newPage();
    await context.route('https://steamcommunity.com/id/other/inventory/', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: fixture('inventory').replace(
          'var g_bViewingOwnProfile = true;',
          'var g_bViewingOwnProfile = false;',
        ),
      }),
    );
    const before = stub.requests.length;
    await steam.goto('https://steamcommunity.com/id/other/inventory/');
    await steam.waitForTimeout(1000);
    await expect(steam.locator('.floatline-tile')).toHaveCount(0);
    expect(stub.requests.slice(before).some((request) => request.path.includes('inventory'))).toBe(
      false,
    );
  });
});

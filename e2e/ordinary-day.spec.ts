/**
 * What an ordinary day leaves in the browser's own list of the extension's errors (chrome://extensions, "Errors"): nothing.
 * Chrome keeps that list in developer mode alone. It holds each `console.error`, each promise nobody caught and each request
 * stopped on its way to a host the extension has no permission for; no warning, no dead network and no answer such as 404.
 */
import type { Page } from '@playwright/test';
import { STUB_ORDERS, STUB_SELLER_STEAM_ID, STUB_TRADE_URL } from '../src/api/stub.ts';
import { DEVELOPMENT_EXTENSION_ID } from '../src/manifest.ts';
import { endSession, fakeToken } from '../test/support/fake-steam.ts';
import {
  expect,
  openPopup,
  pairFromSite,
  signInToSteam,
  SITE,
  STEAM_COMMUNITY_PORT,
  STEAM_SIGN_IN,
  test,
} from './support/harness.ts';

/** Turns the list on for this extension, as it is for one loaded from a folder. */
async function collectErrors(extensions: Page, extensionId: string): Promise<void> {
  await extensions.goto('chrome://extensions');
  await extensions.evaluate(`(async () => {
    const { developerPrivate } = chrome;
    await developerPrivate.updateProfileConfiguration({ inDeveloperMode: true });
    await developerPrivate.updateExtensionConfiguration({
      extensionId: '${extensionId}', errorCollection: true,
    });
  })()`);
}

function listedErrors(extensions: Page, extensionId: string): Promise<string[]> {
  return extensions.evaluate<string[]>(`(async () => {
    const { manifestErrors, runtimeErrors } =
      await chrome.developerPrivate.getExtensionInfo('${extensionId}');
    return [...manifestErrors, ...runtimeErrors].map((error) => error.message);
  })()`);
}

test('an ordinary day leaves no error in the browser’s list: selling, Steam’s pages, and the end and renewal of the Steam session', async ({
  context,
  extensionId,
  stub,
  steam,
}) => {
  test.setTimeout(60_000);
  const extensions = await context.newPage();
  await collectErrors(extensions, extensionId);
  const { popup: selling, salesToFollow } = stub;
  const site = await context.newPage();
  await site.goto(`${SITE}/market`);
  /** The site's word that something changed: the worker asks Floatline now. */
  const look = () =>
    site.evaluate((id) => {
      void chrome.runtime.sendMessage(id, { type: 'floatline/look', version: 1 });
    }, DEVELOPMENT_EXTENSION_ID);
  const since = new Date().toISOString();

  // Connected with nothing sold: Floatline gets the day's token.
  const today = fakeToken(STUB_SELLER_STEAM_ID, { jti: 'today' });
  steam.accessToken = today;
  await signInToSteam(context, steam);
  stub.salesToFollow = [];
  stub.popup = { ...selling, sales: [], steam: { state: 'waiting', since, hidden: false } };
  await pairFromSite(context);
  const given = () =>
    stub.steamSignIns.flatMap((said) => (said.account === 'seller' ? [said.token] : []));
  await expect.poll(given).toEqual([today]);

  // The day ends, and a skin sells before anybody knows of it: Steam sends every page to its sign-in.
  endSession(steam, STEAM_SIGN_IN);
  stub.salesToFollow = salesToFollow;
  stub.popup = { ...stub.popup, sales: selling.sales };
  await look();
  const popup = await openPopup(context, extensionId);
  // What stands in the way of the sale comes before the sale.
  await expect(popup.getByTestId('trouble')).toContainText('Your Steam session ended');
  expect(stub.reports).toEqual([]);

  // Floatline sees it too: Steam's page opens behind, the next token goes to Floatline, and the offer goes out.
  stub.popup = { ...stub.popup, steam: { state: 'ended', since, hidden: true } };
  await look();
  await expect.poll(given, { timeout: 25_000 }).toEqual([today, steam.accessToken]);
  await expect
    .poll(() => stub.reports.map((report) => report.orderId))
    .toEqual([STUB_ORDERS.toSend]);
  await expect.poll(() => stub.cancelled).toEqual([STUB_ORDERS.cancel]);
  const steamTabs = () =>
    context.pages().filter((page) => page.url().includes(`:${String(STEAM_COMMUNITY_PORT)}/`));
  await expect.poll(steamTabs).toEqual([]);

  // The pages it runs on, and its own.
  await popup.reload();
  await popup.getByTestId('settings-toggle').click();
  const page = await context.newPage();
  await page.goto('https://steamcommunity.com/id/someone/inventory/');
  await page.locator('#floatline-inventory-bar').waitFor();
  await page.goto('https://steamcommunity.com/id/someone/tradeoffers/sent/');
  await page.goto(STUB_TRADE_URL);
  await page.goto(`chrome-extension://${extensionId}/welcome.html`);
  await page.locator('#welcome > main').waitFor();

  expect(await listedErrors(extensions, extensionId)).toEqual([]);
  // The list is read right: an error of the worker's is on it.
  const [worker] = context.serviceWorkers();
  await worker?.evaluate(() => {
    console.error('An error to be listed');
  });
  await expect.poll(() => listedErrors(extensions, extensionId)).toEqual(['An error to be listed']);
});

/**
 * A press is a mouse down and a mouse up on one node. The popup and the panel on Steam's offer page are drawn anew while they are
 * open, as the worker or Steam's page has something new: what can be pressed has to be the same node through that, and
 * a press held through it has to act, and once.
 */
import type { Locator, Page } from '@playwright/test';
import { STUB_ORDERS, STUB_TRADE_URL } from '../src/api/stub.ts';
import { expect, openPopup, pairFromSite, signInToSteam, test } from './support/harness.ts';

/**
 * Puts the mouse down on it and leaves it there. Hovering brings it into view first, and fails where something else lies over
 * it: in a computer's wider font the rows are taller, and the popup's last button is under its foot.
 */
async function press(page: Page, button: Locator): Promise<void> {
  await expect(button).toBeEnabled();
  await button.hover();
  await page.mouse.down();
}

/** Marks what can be pressed now; the names of what is there without its mark later. */
const PRESSED = 'button, a, summary, input';
const mark = (page: Page) =>
  page.evaluate((selector) => {
    for (const element of document.querySelectorAll(selector)) Reflect.set(element, 'marked', true);
  }, PRESSED);
const replaced = (page: Page) =>
  page.evaluate(
    (selector) =>
      [...document.querySelectorAll(selector)]
        .filter((element) => Reflect.get(element, 'marked') !== true)
        .map((element) => element.outerHTML),
    PRESSED,
  );

test('the popup drawn anew keeps each thing to press, and a press held through it cancels once', async ({
  context,
  extensionId,
  stub,
  steam,
}) => {
  // What could not go by itself waits for a press: there is most to press then.
  steam.send = 'refuse';
  steam.cancel = 'refuse';
  await signInToSteam(context, steam);
  await pairFromSite(context);
  const popup = await openPopup(context, extensionId);
  await expect(popup.getByTestId(`send-${STUB_ORDERS.toSend}`)).toBeEnabled();
  const row = popup.locator(`[data-order="${STUB_ORDERS.cancel}"]`);
  await expect(row).toContainText('Steam did not cancel offer 7300000002');
  const cancels = () => steam.requests.filter(({ path }) => path.endsWith('/cancel')).length;
  const byItself = cancels();

  const balance = popup.getByTestId('balance');
  /** Floatline has another balance, and the worker has something new: the popup is drawn anew. */
  const somethingNew = async (cents: number) => {
    stub.popup = { ...stub.popup, available: { amount: String(cents), currency: 'USD' } };
    await popup.evaluate(async (at) => {
      const { followView } = await chrome.storage.session.get('followView');
      const seen = {
        ...{ step: 'watch', offerState: 3, tradeStatus: 3, problem: null, fallback: null },
        ...{ reference: 'FL-ZZ2349', leftover: [], leftoverAsking: [], canceledItem: null },
      };
      const another = `3b2c6f4a-91d7-4e0b-8c35-${String(at).padStart(12, '0')}`;
      const next: unknown = { ...Object(followView), [another]: seen };
      await chrome.storage.session.set({ followView: next });
    }, cents);
  };
  await mark(popup);
  for (const [cents, words] of [
    [25_000, '$250.00'],
    [26_000, '$260.00'],
    [27_000, '$270.00'],
  ] as const) {
    await somethingNew(cents);
    await expect(balance).toHaveText(words);
    // And a second of the countdowns.
    await popup.waitForTimeout(1_100);
    expect(await replaced(popup)).toEqual([]);
  }

  await press(popup, popup.getByTestId(`cancel-${STUB_ORDERS.cancel}`));
  await somethingNew(28_000);
  await popup.waitForTimeout(1_500);
  // Nothing moves under the pointer meanwhile.
  await expect(balance).toHaveText('$270.00');
  expect(cancels()).toBe(byItself);
  await popup.mouse.up();
  await expect.poll(cancels).toBe(byItself + 1);
  await expect(balance).toHaveText('$280.00');
  await popup.waitForTimeout(500);
  expect(cancels()).toBe(byItself + 1);
});

test('the panel on Steam’s offer page drawn anew keeps Send offer, and a press held through it sends once', async ({
  context,
  scene,
}) => {
  await pairFromSite(context);
  const page = await context.newPage();
  await page.goto(STUB_TRADE_URL);
  const panel = page.locator('#floatline-trade-offer-panel');
  const send = panel.getByTestId('panel-send');
  const tagged = panel.locator('[data-check="message"]');
  await expect(tagged).toHaveAttribute('data-state', 'pass');
  await expect(send).toBeEnabled();
  await send.evaluate((element) => Reflect.set(element, 'marked', true));
  const isThere = () => send.evaluate((element): unknown => Reflect.get(element, 'marked'));
  /** What Steam's page has in its message: the panel is drawn anew for each. */
  const write = (words: string) =>
    page.evaluate((text) => {
      const field = document.getElementById('trade_offer_note');
      if (field instanceof HTMLTextAreaElement) field.value = text;
    }, words);
  await write('something else');
  await expect(tagged).toHaveAttribute('data-state', 'fail');
  await expect(send).toBeDisabled();
  await write('Floatline sale FL-7K2M9Q');
  await expect(tagged).toHaveAttribute('data-state', 'pass');
  expect(await isThere()).toBe(true);

  await press(page, send);
  await write('something else');
  await page.waitForTimeout(700);
  await write('Floatline sale FL-7K2M9Q');
  await page.waitForTimeout(700);
  await expect(tagged).toHaveAttribute('data-state', 'pass');
  expect(scene.steamPosts).toEqual([]);
  await page.mouse.up();
  await expect(panel.getByText(/Offer sent and reported to Floatline/)).toBeVisible();
  expect(scene.steamPosts).toEqual(['/tradeoffer/new/send']);
});

test('a press whose end a script of Steam’s page keeps to itself does not leave the panel as it was', async ({
  context,
  scene,
}) => {
  await pairFromSite(context);
  const page = await context.newPage();
  await page.addInitScript(() => {
    for (const name of ['pointerup', 'mouseup', 'click']) {
      const keep = (event: Event) => {
        if (Reflect.get(window, 'keepsPresses') === true) event.stopImmediatePropagation();
      };
      window.addEventListener(name, keep, true);
    }
  });
  await page.goto(STUB_TRADE_URL);
  const panel = page.locator('#floatline-trade-offer-panel');
  const send = panel.getByTestId('panel-send');
  await expect(send).toBeEnabled();
  await page.evaluate(() => Reflect.set(window, 'keepsPresses', true));
  await press(page, send);
  await page.mouse.up();
  await page.evaluate(() => {
    const field = document.getElementById('trade_offer_note');
    if (field instanceof HTMLTextAreaElement) field.value = 'something else';
  });
  // It says that the message is another now, a few seconds late.
  await expect(panel.locator('[data-check="message"]')).toHaveAttribute('data-state', 'fail', {
    timeout: 10_000,
  });
  await expect(send).toBeDisabled();
  expect(scene.steamPosts).toEqual([]);
});

/** The warning on Steam's API key page. */
import type { Page } from '@playwright/test';
import { expect, openPopup, pairFromSite, signInToSteam, test } from './support/harness.ts';

const KEY_PAGE = 'https://steamcommunity.com/dev/apikey';
/** What the stand-in's page says of the key, its site and the session of Steam's own form. */
const THE_PAGES_OWN = /MADE-UP|made-up-session|steam-trade-check/i;

/** What the toolbar's button says and in what color, in front of the key page and of any other. */
const button = (popup: Page) =>
  popup.evaluate(async () => {
    const { id: other } = (await chrome.tabs.getCurrent()) ?? {};
    const said: Record<string, unknown> = {};
    for (const { id } of await chrome.tabs.query({})) {
      if (id === undefined) continue;
      const at = { tabId: id };
      const badge = await chrome.action.getBadgeText(at);
      const color = (await chrome.action.getBadgeBackgroundColor(at)).slice(0, 3).join(' ');
      const title = await chrome.action.getTitle(at);
      if (id === other) said.elsewhere = [badge, color, title];
      else if (title !== (await chrome.action.getTitle({})) || badge === '!')
        said.there = [badge, color, title];
    }
    return said;
  });

const GOLD = '255 207 107';
const CORAL = '255 106 74';
const GRAY = '133 122 110';

test('warns on Steam’s API key page, there alone, linked to nobody, and is back the next time after it was put away', async ({
  context,
  extensionId,
}) => {
  const popup = await openPopup(context, extensionId);
  const page = await context.newPage();
  await page.goto(KEY_PAGE);
  const warning = page.locator('#floatline-api-key-warning');
  await expect(warning).toContainText('Floatline never needs your Steam API key');
  await expect.poll(async () => (await button(popup)).there).toEqual(['!', CORAL, 'Scam warning']);

  await warning.getByRole('button', { name: 'I made it myself' }).click();
  await expect(warning).toHaveCount(0);
  await page.reload();
  await expect(warning).toBeVisible();
  await page.goto('https://steamcommunity.com/id/someone/tradeoffers/sent/');
  await expect.poll(async () => (await button(popup)).there).toBeUndefined();
});

/** Where the box and Steam's own parts are on the page: top and bottom, in whole pixels. */
const places = (page: Page) =>
  page.evaluate(() => {
    const place = (selector: string) => {
      const box = document.querySelector(selector)?.getBoundingClientRect();
      return box === undefined ? null : [Math.round(box.top), Math.round(box.bottom)];
    };
    return {
      box: place('#floatline-api-key-warning'),
      strip: place('#BG_top'),
      title: place('#mainContents h2'),
      content: place('#bodyContents_ex h2'),
      revoke: place('input[name="Revoke"]'),
    };
  });

test('stands across the top of Steam’s content, covers nothing of it and leaves the title where it is', async ({
  context,
  scene,
}) => {
  const page = await context.newPage();
  for (const width of [980, 1500]) {
    await page.setViewportSize({ width, height: 800 });
    // Steam's page as it is without the extension's box.
    await page.goto('about:blank');
    await page.setContent(scene.apiKey);
    const before = await places(page);
    await page.goto(KEY_PAGE);
    await page.locator('#floatline-api-key-warning').waitFor();
    const after = await places(page);
    const [top, bottom] = after.box ?? [];
    if (top === undefined || bottom === undefined) throw new Error('There is no box');
    expect([after.strip, after.title]).toEqual([before.strip, before.title]);
    expect(top).toBeGreaterThanOrEqual(before.strip?.[1] ?? Infinity);
    expect(bottom).toBeLessThanOrEqual(after.content?.[0] ?? 0);
    // The rest is as much further down as the box is high, and no more.
    for (const part of ['content', 'revoke'] as const) {
      expect(after[part], part).toEqual(before[part]?.map((at) => at + bottom - top));
    }
  }
  await page.locator('input[name="Revoke"]').click();
  expect(scene.steamPosts).toEqual(['/dev/revokekey']);
});

test('is one line where the box would cover something of Steam’s, and gone where even that would', async ({
  context,
  extensionId,
  scene,
}) => {
  const popup = await openPopup(context, extensionId);
  const steams = scene.apiKey;
  // Steam's content stands at a height of its own, whatever comes before it.
  const at = (top: number) =>
    steams.replace(
      '</style>',
      `#bodyContents_ex { position: absolute; top: ${String(top)}px; }</style>`,
    );
  const page = await context.newPage();
  const warning = page.locator('#floatline-api-key-warning');
  scene.apiKey = at(250);
  await page.goto(KEY_PAGE);
  await expect(warning).toContainText('Floatline never needs your Steam API key');
  await expect(warning.getByRole('button')).toHaveCount(0);
  const { box, content } = await places(page);
  expect(box?.[1]).toBeLessThanOrEqual(content?.[0] ?? 0);

  scene.apiKey = at(203);
  await page.goto(KEY_PAGE);
  await expect.poll(async () => (await button(popup)).there).toEqual(['!', CORAL, 'Scam warning']);
  await expect(warning).toHaveCount(0);
});

test('on a page of another shape stands before the block that has Steam’s button', async ({
  context,
  scene,
}) => {
  const page = await context.newPage();
  scene.apiKey = scene.apiKey.replaceAll('bodyContents_ex', 'another_name');
  await page.goto(KEY_PAGE);
  const warning = page.locator('#floatline-api-key-warning');
  await expect(warning.getByRole('button', { name: 'Revoke my key' })).toBeVisible();
  expect(await warning.evaluate((host) => host.nextElementSibling?.id)).toBe('BG_bottom');
});

test('puts away, the toolbar’s button on that page says and looks what it does elsewhere', async ({
  context,
  extensionId,
  steam,
}) => {
  await signInToSteam(context, steam);
  await pairFromSite(context);
  const popup = await openPopup(context, extensionId);
  const elsewhere = ['2', GOLD, '2 offers to send or confirm'];
  await expect.poll(async () => (await button(popup)).elsewhere).toEqual(elsewhere);
  const page = await context.newPage();
  await page.goto(KEY_PAGE);
  await expect.poll(async () => (await button(popup)).there).toEqual(['!', CORAL, 'Scam warning']);
  await page
    .locator('#floatline-api-key-warning')
    .getByRole('button', { name: 'I made it myself' })
    .click();
  // With no title of its own the browser says the extension's name there, which is never out of date.
  await expect.poll(async () => (await button(popup)).there).toEqual(['2', GOLD, '']);
  expect((await button(popup)).elsewhere).toEqual(elsewhere);
  // And what it says later.
  await popup.getByTestId('settings-toggle').click();
  await popup.getByTestId('pause').click();
  await expect.poll(async () => (await button(popup)).there).toEqual(['II', GRAY, '']);
  expect((await button(popup)).elsewhere).toEqual(['II', GRAY, 'You paused sending']);
});

test('says nothing of the key to anybody: the worker, Floatline, Steam or the browser’s storage', async ({
  context,
  extensionId,
  stub,
  steam,
}) => {
  await signInToSteam(context, steam);
  await pairFromSite(context);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  await worker.evaluate(() => {
    const heard: unknown[] = [];
    Reflect.set(globalThis, 'heard', heard);
    chrome.runtime.onMessage.addListener((message) => {
      heard.push(message);
    });
  });
  const requests: string[] = [];
  context.on('request', (request) => {
    requests.push(
      `${request.url()} ${JSON.stringify(request.headers())} ${request.postData() ?? ''}`,
    );
  });
  const popup = await openPopup(context, extensionId);
  const page = await context.newPage();
  await page.goto(KEY_PAGE);
  const warning = page.locator('#floatline-api-key-warning');
  await expect(warning).toBeVisible();
  await warning.getByRole('button', { name: 'I made it myself' }).click();
  await expect(warning).toHaveCount(0);

  const heard = () => worker.evaluate((): unknown => Reflect.get(globalThis, 'heard'));
  await expect.poll(heard).toContainEqual({ kind: 'key_page', warns: false });
  expect(await page.content()).toMatch(THE_PAGES_OWN);
  expect(JSON.stringify(await heard())).not.toMatch(THE_PAGES_OWN);
  expect(requests.join('\n')).not.toMatch(THE_PAGES_OWN);
  // The worker's own requests, as the two stand-ins took them.
  expect(JSON.stringify([stub.requests, steam.requests])).not.toMatch(THE_PAGES_OWN);
  const kept = await popup.evaluate(async () =>
    JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]),
  );
  expect(kept).not.toMatch(THE_PAGES_OWN);
});

test('“Revoke my key” presses Steam’s own button, for the user and for no script of the page', async ({
  context,
  scene,
}) => {
  const page = await context.newPage();
  await page.goto(KEY_PAGE);
  const warning = page.locator('#floatline-api-key-warning');
  const revoke = warning.getByRole('button', { name: 'Revoke my key' });
  await expect(revoke).toBeVisible();
  await page.evaluate(() => {
    document
      .getElementById('floatline-api-key-warning')
      ?.shadowRoot?.querySelector<HTMLElement>('[data-testid="revoke-key"]')
      ?.click();
  });
  await page.waitForTimeout(300);
  expect(scene.steamPosts).toEqual([]);

  // Steam draws its page again: its button is another now, or gone.
  await page.evaluate(() => {
    const form = document.getElementById('editForm');
    form?.replaceWith(form.cloneNode(true));
  });
  await revoke.click();
  await expect(page.getByText('Make a key')).toBeVisible();
  expect(scene.steamPosts).toEqual(['/dev/revokekey']);
});

test('says so when Steam’s own button is not there any more', async ({ context, scene }) => {
  const page = await context.newPage();
  await page.goto(KEY_PAGE);
  const warning = page.locator('#floatline-api-key-warning');
  await warning.getByRole('button', { name: 'Revoke my key' }).waitFor();
  await page.evaluate(() => document.getElementById('editForm')?.remove());
  await warning.getByRole('button', { name: 'Revoke my key' }).click();
  await expect(warning).toContainText('Nothing was revoked. Reload the page and try again.');
  expect(scene.steamPosts).toEqual([]);
});

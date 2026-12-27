/**
 * Pictures of the popup, the welcome page and the panels, to look at. Skipped unless
 * `FLOATLINE_SCREENSHOTS` names a folder; that run alone reaches the network, for the three font families.
 */
import { join } from 'node:path';
import { STUB_TRADE_URL } from '../src/api/stub.ts';
import { expect, openPopup, pairFromSite, test } from './support/harness.ts';

const folder = process.env.FLOATLINE_SCREENSHOTS;

test.describe('screenshots', () => {
  test.skip(folder === undefined, 'set FLOATLINE_SCREENSHOTS to a folder to take them');
  const at = (name: string) => join(folder ?? '', `${name}.png`);

  test('popup, welcome page and Steam panels', async ({ context, extensionId }) => {
    await pairFromSite(context);
    const popup = await openPopup(context, extensionId);
    await expect(popup.getByTestId('sale-alert')).toBeVisible();
    await popup.waitForTimeout(1500);
    await popup.screenshot({ path: at('popup-alert') });
    await popup.reload();
    await expect(popup.getByTestId('balance')).toBeVisible();
    await popup.waitForTimeout(800);
    await popup.screenshot({ path: at('popup-overview') });
    await popup.getByTestId('settings-toggle').click();
    await popup.screenshot({ path: at('popup-settings') });

    const welcome = await context.newPage();
    await welcome.setViewportSize({ width: 1200, height: 720 });
    await welcome.goto(`chrome-extension://${extensionId}/welcome.html`);
    await welcome.waitForTimeout(1500);
    await welcome.screenshot({ path: at('welcome') });

    const steam = await context.newPage();
    await steam.setViewportSize({ width: 1200, height: 620 });
    await steam.goto(STUB_TRADE_URL);
    await expect(steam.locator('[data-check="item"]')).toHaveAttribute('data-state', 'pass');
    await steam.waitForTimeout(1000);
    await steam.screenshot({ path: at('trade-offer-panel') });

    await steam.setViewportSize({ width: 1200, height: 640 });
    await steam.goto('https://steamcommunity.com/id/someone/inventory/');
    await steam.click('[id="730_2_41000000025"]');
    await steam.waitForTimeout(1000);
    await steam.screenshot({ path: at('inventory-overlay') });

    await steam.goto('https://steamcommunity.com/id/someone/tradeoffers/sent/');
    await steam.waitForTimeout(1000);
    await steam.screenshot({ path: at('sent-offers'), fullPage: true });
  });
});

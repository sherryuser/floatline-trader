/**
 * Draws the toolbar icons (PNG, as browsers want them) from the mark:
 * `node scripts/render-icons.ts`. Run once when the mark changes; the PNGs are committed.
 *
 * The toolbar's are the mark alone, in its drawing for small sizes, for the browser puts its own button around it: as it is,
 * and in one gray for while the seller has paused the sending. The two the browser shows on its pages of extensions and in
 * notifications are the app's icon.
 */
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ICONS = [
  [16, 'mark-small.svg', 'icon'],
  [32, 'mark-small.svg', 'icon'],
  [16, 'mark-small-paused.svg', 'icon-paused'],
  [32, 'mark-small-paused.svg', 'icon-paused'],
  [48, 'app-icon.svg', 'icon'],
  [128, 'app-icon.svg', 'icon'],
] as const;

const browser = await chromium.launch({ headless: true });
try {
  for (const [size, drawing, name] of ICONS) {
    const drawn = await readFile(join(root, 'assets', drawing), 'utf8');
    // The toolbar gives 16 pixels and the mark is drawn at 18 there: the margin of its own drawing goes.
    const svg = Buffer.from(drawn.replace('viewBox="0 0 100 100"', 'viewBox="4 6 88 88"'));
    const page = await browser.newPage({
      viewport: { width: size, height: size },
      deviceScaleFactor: 1,
    });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent"><img alt="" src="data:image/svg+xml;base64,${svg.toString('base64')}" style="display:block;width:${size}px;height:${size}px"></body></html>`,
    );
    // The drawing has masks of its own: give it a moment before the picture is taken.
    await page.waitForTimeout(300);
    await page.screenshot({
      path: join(root, `assets/icons-toolbar/${name}-${size}.png`),
      omitBackground: true,
    });
    await page.close();
  }
} finally {
  await browser.close();
}

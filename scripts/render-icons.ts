/**
 * Draws the toolbar icons (PNG, as browsers want them) from the mark:
 * `node scripts/render-icons.ts`. Run once when the mark changes; the PNGs are committed.
 */
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const paisley = await readFile(join(root, 'assets/paisley.svg'), 'utf8');
const mask = `url('data:image/svg+xml;base64,${Buffer.from(paisley).toString('base64')}')`;

const browser = await chromium.launch({ headless: true });
try {
  for (const size of [16, 32, 48, 128]) {
    const page = await browser.newPage({
      viewport: { width: size, height: size },
      deviceScaleFactor: 1,
    });
    const radius = Math.round(size * 0.28);
    await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">
<div style="box-sizing:border-box;width:${size}px;height:${size}px;border-radius:${radius}px;background:radial-gradient(90% 90% at 30% 20%, #2b1d11, #110c09);border:${size >= 48 ? 2 : 1}px solid rgba(255,207,107,.5);display:flex;align-items:center;justify-content:center">
<div style="width:54%;height:66%;background:linear-gradient(135deg,#ff8a1f 0%,#ffcf6b 55%,#fff0c2 100%);-webkit-mask:${mask} center / contain no-repeat;mask:${mask} center / contain no-repeat"></div>
</div></body></html>`);
    // The mask is an image: give it a moment to decode before the picture is taken.
    await page.waitForTimeout(300);
    await page.screenshot({
      path: join(root, `assets/icons-toolbar/icon-${size}.png`),
      omitBackground: true,
    });
    await page.close();
  }
} finally {
  await browser.close();
}

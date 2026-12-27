import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests: Playwright's own Chromium, headless, with the extension built into
 * `dist-e2e` for the stub API on 127.0.0.1:3391 and the stand-in site https://floatline.test.
 * Steam's pages are the hand-written fixtures, served in place of steamcommunity.com; every other
 * address is refused, so no test reaches the network, unless `FLOATLINE_SCREENSHOTS` is set: such a
 * run loads the fonts.
 */
export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/support/ports.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 30_000,
  reporter: [['list']],
  use: { trace: 'retain-on-failure' },
});

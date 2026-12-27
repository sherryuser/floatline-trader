/**
 * The end-to-end harness: the built extension loaded into Playwright's own headless Chromium, the
 * stub API as a real HTTP server on 127.0.0.1 (the extension's service worker calls it with a
 * real browser fetch, so its origin, its token and the absence of CORS are all exercised), the
 * fake Steam as two more servers on 127.0.0.1 (the test build names them as Steam's two hosts, so
 * the worker's own reads, sends and cancels reach them with a real fetch and the real Referer
 * rule), Steam's pages served from the hand-written fixtures, and every other address refused.
 */
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, test as base } from '@playwright/test';
import type { BrowserContext, Page, Route } from '@playwright/test';
import { createStubWorld, handleStubRequest } from '../../src/api/stub.ts';
import { SITE_PATHS } from '../../src/site-paths.ts';
import type { StubWorld } from '../../src/api/stub.ts';
import { DEVELOPMENT_EXTENSION_ID } from '../../src/manifest.ts';
import {
  createFakeSteam,
  fakeBrowserCookies,
  handleFakeSteam,
} from '../../test/support/fake-steam.ts';
import type { FakeSteamHost, FakeSteamWorld } from '../../test/support/fake-steam.ts';
import type { SteamFixture } from '../../test/support/fixtures.ts';
import {
  extensionReports,
  isStopped,
  stopOutcome,
  versionToStop,
} from '../../test/support/worker-versions.ts';
import type { WorkerReport } from '../../test/support/worker-versions.ts';
import { PORTS } from './ports.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
export const API_PORT = PORTS.api;
/** The fake Steam's two hosts, as the test build names them (`package.json`'s `test`). */
export const STEAM_COMMUNITY_PORT = PORTS.steamCommunity;
export const STEAM_API_PORT = PORTS.steamApi;
const STEAM_SIGN_IN_PORT = PORTS.steamSignIn;
/** Steam's sign-in host, which no build of the extension has a permission for: another name. */
export const STEAM_SIGN_IN = `http://localhost:${String(STEAM_SIGN_IN_PORT)}`;
export const SITE = 'https://floatline.test';
export const NOW = new Date();

/** A 1×1 picture for every item image. */
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
  'base64',
);

export function fixture(name: SteamFixture): string {
  return readFileSync(join(root, 'test/fixtures/steam', `${name}.html`), 'utf8');
}

let world: StubWorld = createStubWorld(NOW, DEVELOPMENT_EXTENSION_ID);
let server: Server | null = null;
let fakeSteam: FakeSteamWorld = createFakeSteam(NOW);
let steamServers: Server[] | null = null;

function startFakeSteam(host: FakeSteamHost, port: number): Promise<Server> {
  const created = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    const respond = async () => {
      const headers: Record<string, string | undefined> = {};
      for (const [name, value] of Object.entries(request.headers)) {
        headers[name] = Array.isArray(value) ? value.join(', ') : value;
      }
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${String(port)}`);
      const answer = handleFakeSteam(fakeSteam, {
        host,
        method: request.method ?? 'GET',
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers,
        body: chunks.length === 0 ? null : Buffer.concat(chunks).toString('utf8'),
      });
      if (url.pathname === '/tradeoffer/new/send') await fakeSteam.holdSend;
      if ('drop' in answer) {
        // The answer starts and is cut off. (Cut before any byte, Chromium itself sends a POST
        // again on a reused connection, and Steam would make a second offer: the browser's own
        // retry, which no extension can stop.)
        response.writeHead(200, { 'content-type': 'application/json' });
        response.write('{"tradeoffer', () => {
          request.socket.destroy();
        });
        return;
      }
      response.writeHead(answer.status, answer.headers);
      response.end(answer.body);
    };
    request.on('end', () => void respond());
  });
  return new Promise((resolve) =>
    created.listen(port, '127.0.0.1', () => {
      resolve(created);
    }),
  );
}

function startStub(): Promise<Server> {
  const created = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const headers: Record<string, string | undefined> = {};
      for (const [name, value] of Object.entries(request.headers)) {
        headers[name] = Array.isArray(value) ? value.join(', ') : value;
      }
      const answer = handleStubRequest(world, {
        method: request.method ?? 'GET',
        path: request.url ?? '/',
        headers,
        body: chunks.length === 0 ? null : Buffer.concat(chunks).toString('utf8'),
      });
      response.writeHead(answer.status, answer.headers);
      response.end(answer.body);
    });
  });
  return new Promise((resolve) =>
    created.listen(API_PORT, '127.0.0.1', () => {
      resolve(created);
    }),
  );
}

/** What a test changes about Steam's pages and answers. */
export interface SteamScene {
  tradeOffer: string;
  /** Its API key page: of an account with a key, until one is revoked. */
  apiKey: string;
  sendAnswer: { readonly status: number; readonly body: unknown };
  cancelStatus: number;
  /** Requests Steam's pages made to Steam, as the fixtures' own scripts make them. */
  readonly steamPosts: string[];
}

/** A run with `FLOATLINE_SCREENSHOTS` set (`e2e/screenshots.spec.ts`), and no other, may reach the font services. */
const FONT_HOSTS_EXCLUDED =
  ', EXCLUDE fonts.googleapis.com, EXCLUDE fonts.gstatic.com, EXCLUDE api.fontshare.com, EXCLUDE cdn.fontshare.com';

const SITE_PAIRING_PAGE = `<!doctype html><html><body>
<button id="pair" type="button">Pair the extension</button><p id="result"></p>
<script>
document.getElementById('pair').addEventListener('click', function () {
  var started = Date.now();
  var message = { type: 'floatline/pair', version: 1, code: 'K7M3PQ2W', expiresAt: new Date(Date.now() + 600000).toISOString() };
  chrome.runtime.sendMessage('${DEVELOPMENT_EXTENSION_ID}', message, function (answer) {
    document.getElementById('result').textContent = JSON.stringify(answer);
    document.getElementById('result').dataset.ms = String(Date.now() - started);
  });
});
</script></body></html>`;

async function routeEverything(context: BrowserContext, scene: SteamScene): Promise<void> {
  await context.route('**/*', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    // The extension's own files.
    if (url.protocol === 'chrome-extension:') return route.continue();
    const html = (body: string) => route.fulfill({ status: 200, contentType: 'text/html', body });
    if (url.hostname === 'steamcommunity.com') {
      if (request.method() === 'POST') scene.steamPosts.push(url.pathname);
      if (url.pathname === '/tradeoffer/new/' && request.method() === 'GET')
        return html(scene.tradeOffer);
      if (url.pathname === '/dev/apikey') return html(scene.apiKey);
      if (url.pathname === '/dev/revokekey') {
        scene.apiKey = fixture('api-key-none');
        return html(scene.apiKey);
      }
      if (url.pathname === '/tradeoffer/new/send') {
        return route.fulfill({
          status: scene.sendAnswer.status,
          contentType: 'application/json',
          body: JSON.stringify(scene.sendAnswer.body),
        });
      }
      if (/^\/tradeoffer\/\d+\/cancel$/.test(url.pathname)) {
        return route.fulfill({
          status: scene.cancelStatus,
          contentType: 'application/json',
          body: '{}',
        });
      }
      if (/^\/(id|profiles)\/[^/]+\/tradeoffers\/sent\/?$/.test(url.pathname))
        return html(fixture('sent-offers'));
      if (/^\/(id|profiles)\/[^/]+\/inventory\/?$/.test(url.pathname))
        return html(fixture('inventory'));
      if (url.pathname.startsWith('/id/other/inventory')) return html(fixture('inventory'));
      return route.fulfill({ status: 404, body: '' });
    }
    if (url.hostname === 'images.floatline.test') {
      return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });
    }
    if (url.origin === SITE) return html(SITE_PAIRING_PAGE);
    if (url.origin === STEAM_SIGN_IN) return route.continue();
    if (
      url.hostname === '127.0.0.1' &&
      [API_PORT, STEAM_COMMUNITY_PORT, STEAM_API_PORT].map(String).includes(url.port)
    ) {
      return route.continue();
    }
    const fontHost = [
      'fonts.googleapis.com',
      'fonts.gstatic.com',
      'api.fontshare.com',
      'cdn.fontshare.com',
    ];
    if (process.env.FLOATLINE_SCREENSHOTS !== undefined && fontHost.includes(url.hostname)) {
      // The pictures are taken with the three font families the pages name.
      return route.continue();
    }
    return route.abort();
  });
}

/** The built extension in Playwright's own headless Chromium, on a profile folder of its own. */
export async function launchBrowser(profile: string, scene: SteamScene): Promise<BrowserContext> {
  const extension = join(root, 'dist-e2e');
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      // No name resolves but the stub API's address: whatever the routes below do not answer
      // cannot reach the network, even a tab the extension opens before the routes attach.
      `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost${
        process.env.FLOATLINE_SCREENSHOTS === undefined ? '' : FONT_HOSTS_EXCLUDED
      }`,
    ],
  });
  await routeEverything(context, scene);
  return context;
}

interface Fixtures {
  scene: SteamScene;
  context: BrowserContext;
  extensionId: string;
  stub: StubWorld;
  /** The fake Steam the worker talks to, fresh for each test. */
  steam: FakeSteamWorld;
}

export const test = base.extend<Fixtures>({
  stub: async ({}, use) => {
    server ??= await startStub();
    world = createStubWorld(new Date(), DEVELOPMENT_EXTENSION_ID);
    await use(world);
  },
  steam: async ({}, use) => {
    steamServers ??= await Promise.all([
      startFakeSteam('community', STEAM_COMMUNITY_PORT),
      startFakeSteam('api', STEAM_API_PORT),
      startFakeSteam('sign_in', STEAM_SIGN_IN_PORT),
    ]);
    fakeSteam = createFakeSteam(new Date());
    await use(fakeSteam);
  },
  scene: async ({}, use) => {
    await use({
      tradeOffer: fixture('trade-offer'),
      apiKey: fixture('api-key'),
      sendAnswer: {
        status: 200,
        body: { tradeofferid: '7300000009', needs_mobile_confirmation: true },
      },
      cancelStatus: 200,
      steamPosts: [],
    });
  },
  context: async ({ scene, stub, steam }, use) => {
    // The API's and Steam's worlds are fresh before the browser starts: no request recorded yet.
    stub.requests.length = 0;
    steam.requests.length = 0;
    const context = await launchBrowser(mkdtempSync(join(tmpdir(), 'floatline-e2e-')), scene);
    await use(context);
    await context.close();
  },
  extensionId: async ({ context }, use) => {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await use(new URL(worker.url()).host);
  },
});

export const expect = test.expect;

/** The popup, opened as a page of its own at the popup's size. */
export async function openPopup(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  await page.setViewportSize({ width: 380, height: 600 });
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  return page;
}

/**
 * Stops the extension's service worker as Chrome stops an idle one, and answers whether it is
 * still stopped. The extension's first run is let finish first: its worker installed and activated
 * (a stop before that discards the worker instead, `test/support/worker-versions.ts`), and the
 * welcome page it opens drawn from the worker's answer. Until it has that a stop is undone at once by
 * its question; after, nothing asks.
 */
export async function stopSettledWorker(context: BrowserContext): Promise<() => boolean> {
  const control = await context.newPage();
  const cdp = await context.newCDPSession(control);
  const reports: WorkerReport[] = [];
  cdp.on('ServiceWorker.workerVersionUpdated', (event) => {
    reports.push(...extensionReports(event.versions, DEVELOPMENT_EXTENSION_ID));
  });
  await cdp.send('ServiceWorker.enable');
  const isWelcome = (page: Page) => page.url().endsWith('/welcome.html');
  await expect.poll(() => context.pages().some(isWelcome)).toBe(true);
  const welcome = context.pages().find(isWelcome);
  if (welcome === undefined) throw new Error('The welcome page closed before it was drawn');
  await welcome.locator('#welcome > main').waitFor();
  await expect.poll(() => versionToStop(reports)).not.toBeNull();
  const versionId = versionToStop(reports) ?? '';
  const sent = reports.length;
  await cdp.send('ServiceWorker.stopWorker', { versionId });
  await expect.poll(() => stopOutcome(reports.slice(sent), versionId)).toBe('stopped');
  return () => isStopped(reports, versionId);
}

/** The browser is signed in to the fake Steam, as the world has it. */
export async function signInToSteam(context: BrowserContext, steam: FakeSteamWorld): Promise<void> {
  await context.addCookies(fakeBrowserCookies(steam));
}

/**
 * Pairs the extension the way the Floatline site does, through `externally_connectable`. A pairing
 * needs Steam signed in: a browser that is not is signed in for it alone, and left as it was.
 */
export async function pairFromSite(context: BrowserContext): Promise<void> {
  const signedIn = (await context.cookies()).some(({ name }) => name === 'steamLoginSecure');
  if (!signedIn) await signInToSteam(context, fakeSteam);
  const site = await context.newPage();
  await site.goto(`${SITE}${SITE_PATHS.accountPairing}`);
  await site.click('#pair');
  await expect(site.locator('#result')).toHaveText(
    '{"type":"floatline/paired","tokenId":"7f0c2b1e-4d5a-4c3b-9a8e-1f2d3c4b5a69"}',
  );
  await site.close();
  if (!signedIn) await context.clearCookies();
}

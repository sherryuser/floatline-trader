// @vitest-environment node
/**
 * Only the background worker talks to Floatline's API and holds the token. The scripts that run
 * on Steam's pages (the panels in their own world, the agents in Steam's) are built here as the
 * build builds them, and fail this test if they take in the API client, the background worker,
 * the browser's storage or the token's storage key; the agents, running inside Steam's page, may
 * not even talk to the rest of the extension.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { describe, expect, it } from 'vitest';
import { isScriptName, recorderIn, SCRIPT_ENTRIES, scriptBuildOptions } from '../scripts/bundle.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const STEAM_PAGE_SCRIPTS = {
  'trade-offer-panel': 'src/steam/trade-offer/panel.ts',
  'sent-offers-panel': 'src/steam/sent-offers/panel.ts',
  'inventory-overlay': 'src/steam/inventory/overlay.ts',
  'api-key-warning': 'src/steam/api-key/main.ts',
} as const;

const AGENTS = {
  'trade-offer-agent': 'src/steam/trade-offer/agent-main.ts',
  'sent-offers-agent': 'src/steam/sent-offers/agent-main.ts',
} as const;

async function bundle(entry: string) {
  const name = Object.entries(SCRIPT_ENTRIES).find(([, path]) => path === entry)?.[0];
  if (name === undefined || !isScriptName(name)) throw new Error(`${entry} is not a build script`);
  const result = await esbuild.build({
    ...scriptBuildOptions(root, [name], {
      apiOrigin: 'http://127.0.0.1:3200',
      siteOrigins: ['http://localhost:3100'],
    }),
    write: false,
    metafile: true,
    outdir: join(root, 'measure'),
    logLevel: 'silent',
  });
  return {
    metafile: result.metafile,
    inputs: Object.keys(result.metafile.inputs),
    text: result.outputFiles.map((file) => file.text).join('\n'),
  };
}

describe('scripts on Steam’s pages', () => {
  for (const [name, entry] of Object.entries({ ...STEAM_PAGE_SCRIPTS, ...AGENTS })) {
    it(`${name} takes in neither the API client nor the background worker, nor storage`, async () => {
      const { inputs, text } = await bundle(entry);
      expect(
        inputs.filter((input) => input.includes('src/api/') || input.includes('src/background/')),
      ).toEqual([]);
      expect(text).not.toContain('chrome.storage');
      expect(text).not.toMatch(/['"]token['"]/);
      expect(text).not.toContain('/api/v1/');
      expect(text).not.toContain('Authorization');
      expect(text).not.toContain('http://127.0.0.1:3200');
      // Nothing of the seller's Steam session or of Steam's Web API is in a page's script.
      expect(text).not.toContain('loyalty_webapi_token');
      expect(text).not.toContain('IEconService');
      expect(text).not.toContain('access_token');
      expect(text).not.toMatch(/g_sessionID|sessionid|document\.cookie|steamLoginSecure/i);
      // And none asks anybody for anything by itself.
      expect(text).not.toMatch(/fetch\(|XMLHttpRequest/);
      expect(
        inputs.filter((input) => input.includes('steam/web.ts') || input.includes('trading.ts')),
      ).toEqual([]);
    });
  }

  for (const [name, entry] of Object.entries(AGENTS)) {
    it(`${name}, inside Steam’s page, does not reach the extension at all`, async () => {
      const { text } = await bundle(entry);
      expect(text).not.toContain('chrome.');
    });
  }

  it('a store build carries no recorder of Steam’s answers, and one that did would be refused', async () => {
    for (const entry of ['src/background/main.ts', 'src/popup/main.ts']) {
      const { metafile, text } = await bundle(entry);
      expect(recorderIn({ metafile, texts: [{ path: entry, text }] })).toEqual([]);
      // Nor what is told only to one.
      expect(text).not.toContain('token refused');
    }
    const output = {
      ...{ bytes: 1, imports: [], exports: [] },
      inputs: { 'recorder/recorder.ts': { bytesInOutput: 1 } },
    };
    expect(
      recorderIn({
        metafile: { inputs: {}, outputs: { 'background.js': output } },
        texts: [{ path: 'popup.js', text: 'read("steamRecording")' }],
      }),
    ).toEqual(['"Recording" in popup.js', 'recorder/recorder.ts']);
  });

  it('the background worker is the one script with the API client', async () => {
    const { inputs } = await bundle('src/background/main.ts');
    expect(inputs.some((input) => input.endsWith('src/api/client.ts'))).toBe(true);
    expect(inputs.some((input) => input.endsWith('src/api/stub.ts'))).toBe(false);
  });
});

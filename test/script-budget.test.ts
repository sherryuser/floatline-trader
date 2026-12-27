// @vitest-environment node
/**
 * What each script on Steam's pages costs the page, as the build makes it (minified). The budgets
 * are set from what the scripts weigh now, with room to grow a little: a script that passes one
 * has taken in something it should not (a validation library, the API client). The bundled font,
 * which three of them carry as data, is measured and held apart.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { describe, expect, it } from 'vitest';
import { scriptBuildOptions, STEAM_PAGE_SCRIPTS } from '../scripts/bundle.ts';
import type { ScriptName } from '../scripts/bundle.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Bytes of the script itself, the font apart. */
const BUDGETS: Readonly<Record<string, number>> = {
  'trade-offer-agent': 12_000,
  'trade-offer-panel': 56_000,
  'sent-offers-agent': 4_000,
  'sent-offers-panel': 48_000,
  'inventory-overlay': 52_000,
  'api-key-warning': 30_000,
};

/** Geist Mono's three weights, as data. */
const FONT_BUDGET = 210_000;

async function measure(name: ScriptName) {
  const result = await esbuild.build({
    ...scriptBuildOptions(root, [name], {
      apiOrigin: 'http://localhost:3200',
      siteOrigins: ['http://localhost:3100'],
    }),
    write: false,
    metafile: true,
    outdir: join(root, 'measure'),
    logLevel: 'silent',
  });
  const output = Object.values(result.metafile.outputs)[0];
  if (output === undefined) throw new Error(`nothing built for ${name}`);
  const inputs = Object.entries(output.inputs);
  const font = inputs
    .filter(([path]) => path.endsWith('.woff2'))
    .reduce((sum, [, input]) => sum + input.bytesInOutput, 0);
  return { total: output.bytes, font, inputs: inputs.map(([path]) => path) };
}

describe('the scripts on Steam’s pages', () => {
  for (const name of STEAM_PAGE_SCRIPTS) {
    it(`${name} stays within its budget, the font apart, and carries no validation library`, async () => {
      const { total, font, inputs } = await measure(name);
      expect(total - font).toBeLessThanOrEqual(BUDGETS[name] ?? 0);
      expect(font).toBeLessThanOrEqual(FONT_BUDGET);
      expect(inputs.filter((path) => path.includes('node_modules'))).toEqual([]);
    });
  }
});

/** The hand-written Steam pages, read as text, with any of their values changed. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const folder = join(dirname(fileURLToPath(import.meta.url)), '../fixtures/steam');

export type SteamFixture = 'trade-offer' | 'inventory' | 'sent-offers' | 'api-key' | 'api-key-none';

export function fixtureHtml(
  name: SteamFixture,
  changes: readonly (readonly [string, string])[] = [],
): string {
  let html = readFileSync(join(folder, `${name}.html`), 'utf8');
  for (const [from, to] of changes) {
    if (!html.includes(from)) throw new Error(`The ${name} fixture has no ${from}`);
    html = html.replace(from, to);
  }
  return html;
}

/** A fixture page with its own scripts run, as the browser would. */
export function fixturePage(
  name: SteamFixture,
  url: string,
  changes: readonly (readonly [string, string])[] = [],
): JSDOM {
  return new JSDOM(fixtureHtml(name, changes), { url, runScripts: 'dangerously' });
}

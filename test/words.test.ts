// @vitest-environment node
/**
 * The site's rules on words, held for everything the extension shows: money is "held", never
 * "escrow"; the extension reports an offer, it proves and confirms no delivery; and no payout time
 * is promised beyond the dates the API gives.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = join(dirname(fileURLToPath(import.meta.url)), '../src');

function files(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return name === 'tokens' ? [] : files(path);
    return /\.(ts|html|css)$/.test(name) && !name.endsWith('stub.ts') ? [path] : [];
  });
}

const FORBIDDEN = [
  /escrow/i,
  /prove/i,
  /confirms? delivery/i,
  /to confirm delivery/i,
  /when (Steam’s )?trade protection ends/i,
  /paid when it ends/i,
  /funds released/i,
  /link verified/i,
];

describe('the extension’s words about where to pair', () => {
  it('name Trading setup, where the site offers pairing, and not its Security section', () => {
    const all = files(src)
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n');
    expect(all).not.toMatch(/security section|Account → Security|Account › Security/);
    expect(all).toContain('choose Connect the extension in Account › Trading setup.');
  });
});

describe('the extension’s words about sending', () => {
  it('offer no choice of how: an offer goes out by itself', () => {
    for (const path of files(src)) {
      expect(readFileSync(path, 'utf8'), path).not.toMatch(/one[ _-]click/i);
    }
  });
});

describe('the extension’s words', () => {
  for (const path of files(src)) {
    it(`${path.slice(src.length + 1)} keeps to the site’s words`, () => {
      const text = readFileSync(path, 'utf8')
        // Steam's own variable and field names, and their copies in the contract, are not words
        // shown to anyone.
        .replace(/g_days\w*Escrow/g, '')
        .replace(/\b(escrow_end_date|time_escrow_end|escrowEndDate|timeEscrowEnd)\b/g, '');
      for (const pattern of FORBIDDEN) expect(text).not.toMatch(pattern);
    });
  }
});

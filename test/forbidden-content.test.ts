// @vitest-environment node
/**
 * What may not be in this repository (`scripts/forbidden-content.ts`): each kind is found, and the
 * tests' own made-up values are not taken for real ones. The samples are put together here, so that
 * none stands in this file for the check itself to find.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { forbiddenIn, said } from '../scripts/forbidden-content.ts';
import { STUB_SELLER_STEAM_ID, STUB_TRADE_URL } from '../src/api/stub.ts';
import { fakeToken } from './support/fake-steam.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bytesOf = (text: string) => new TextEncoder().encode(text);
const file = (path: string, content: string | Uint8Array) => ({
  path,
  bytes: typeof content === 'string' ? bytesOf(content) : content,
});
const rulesOf = (path: string, content: string | Uint8Array) =>
  forbiddenIn([file(path, content)]).map((finding) => finding.rule);

const LINK = 'https://steamcommunity.com/tradeoffer/new/';
const steamId = (account: bigint) => String(76_561_197_960_265_728n + account);
/** As code writes a long number: `87_654_321`. */
const grouped = (digits: string) => digits.replace(/\B(?=(?:\d{3})+$)/g, '_');

describe('what may not be in the repository', () => {
  const found: readonly (readonly [string, string])[] = [
    ['a SteamID', `id = '${steamId(12_345_678n)}'`],
    ['a SteamID', `id = '${steamId(4_294_000_000n)}'`],
    ['a SteamID', `id = '${steamId(4_294_967_296n)}'`],
    ['a SteamID', `id = '${steamId(0n)}'`],
    ['a SteamID', `const id = ${grouped(steamId(12_345_678n))}n;`],
    ['an account number', ['accountid_other', '12'].join(': ')],
    ['an account number', `const OTHER_ACCOUNT_ID = ${grouped('87654321')};`],
    ['an account number', ['const BUYER_ACCOUNT', "'87654321'"].join(' = ')],
    ['an account number', ['{"accountid"', '87654321}'].join(':')],
    ['an account number', ['<a data-miniprofile', '"87654321">'].join('=')],
    ['an account number', `partnerAccountId === ${grouped('87654321')}`],
    ['the account of a trade link', `${LINK}?${['partner', '87654321'].join('=')}`],
    ['the account of a trade link', `${LINK}?${['partner', '7'].join('=')}`],
    ['the token of a trade link', `${LINK}?${['token', 'Kd8Rt_4w'].join('=')}`],
    ['an inspect link', `${['csgo_econ', 'action_preview'].join('_')}%20S76561A4000D1`],
    ['an address on a private network', `http://${['10', '1', '2', '3'].join('.')}:5432`],
    ['the token of a trade link', `const LINK_TOKEN = '${['Kd8R', 't_4w'].join('')}';`],
    ['a Floatline reference', `sale ${['FL', 'K7M2QX'].join('-')}`],
    ['a Floatline ID', `player ${['FID', '482190736'].join('-')}`],
    ['an email address', `write to ${['somebody', 'gmail.com'].join('@')}`],
    ['a password in an address', `postgres://floatline:${['hunter2', 'db.example'].join('@')}/x`],
    ['a signed token', fakeToken(STUB_SELLER_STEAM_ID)],
    ['a private key', ['-----BEGIN RSA', 'PRIVATE KEY-----'].join(' ')],
    ['a key of 32 hex digits', `?key=${'0A1B2C3D'.repeat(4)}`],
    ['a service’s key', ['ghp', 'a1B2'.repeat(9)].join('_')],
    ['a Floatline token', ['flxe', `${'aB3-'.repeat(10)}xyz`].join('_')],
    ['a manifest’s key', `"key": "MII${'BIjANBgk'.repeat(20)}"`],
    ['an extension’s id', 'abcdefgh'.repeat(4)],
    ['a font inside a text', `url(${['data:font/woff2', 'base64,AAAA'].join(';')})`],
    ['a file of settings', `copy ${['.', 'env'].join('')} first`],
    ['an address of this machine', `http://${['local', 'host'].join('')}:3200`],
    ['a folder of somebody’s', `${['', 'Users', 'somebody'].join('/')}/x`],
  ];
  for (const [index, [rule, text]] of found.entries()) {
    it(`finds ${rule} (${String(index + 1)})`, () => {
      expect(rulesOf('src/a.ts', `one\n${text}\n`)).toContain(rule);
      expect(forbiddenIn([file('src/a.ts', `one\n${text}\n`)])[0]?.line).toBe(2);
    });
  }

  it('finds a font under any name, a recording and a file of settings by the file itself', () => {
    expect(rulesOf('assets/fonts/Satoshi-Regular.woff2', bytesOf('wOF2....'))).toEqual(['a font']);
    expect(rulesOf('assets/satoshi.txt', bytesOf('wOF2....'))).toEqual(['a font']);
    expect(rulesOf('assets/fonts/geist-mono/GeistMono-Bold.ttf', 'x')).toEqual(['a font']);
    expect(rulesOf('test/recorded/offers.html', 'x')).toEqual(['a recording']);
    expect(rulesOf('test/fixtures/floatline-steam-recording.json', '{}')).toEqual(['a recording']);
    expect(rulesOf(['.', 'env.local'].join(''), 'A=1')).toEqual(['a file of settings']);
    expect(rulesOf('assets/archive.zip', new Uint8Array([80, 75, 3, 4, 0, 255]))).toEqual([
      'a file that is not text',
    ]);
  });

  it('lets through the made-up values the tests use, and addresses of this machine where they belong', () => {
    const text = [
      `${STUB_SELLER_STEAM_ID} ${STUB_TRADE_URL} FL-7K2M9Q FL-ZZ2345 Floatline sale FL-XXXXXX`,
      'someone.invented@example.com pnpm@8.10.2 process.env.HOME',
      'https://user:pass@steamcommunity.com/',
      `${steamId(4_294_000_001n)} ${steamId(4_294_967_295n)} ${LINK}?partner=4294967296&token=a`,
      `accountid_other: 4_294_500_004, accountId: '4294500004', data-miniprofile="4294500004"`,
      `BASE = ${grouped(steamId(0n))}n; MAX_ACCOUNT_ID = 4_294_967_295; account: 'signed_in'`,
    ].join('\n');
    expect(rulesOf('test/a.test.ts', text)).toEqual([]);
    const address = `http://${['local', 'host'].join('')}:3200`;
    expect(rulesOf('test/a.test.ts', address)).toEqual([]);
    expect(rulesOf('scripts/build.ts', address)).toEqual([]);
    expect(rulesOf('README.md', address)).toEqual(['an address of this machine']);
  });

  it('lets through the three weights of Geist Mono the package carries', () => {
    for (const weight of ['Regular', 'Medium', 'SemiBold']) {
      const path = `assets/fonts/geist-mono/GeistMono-${weight}.woff2`;
      expect(rulesOf(path, readFileSync(join(root, path)))).toEqual([]);
    }
  });

  it('prints the start of what it found, never the whole', () => {
    const secret = ['ghp', 'a1B2'.repeat(9)].join('_');
    const [finding] = forbiddenIn([file('src/a.ts', secret)]);
    expect(finding === undefined ? '' : said(finding)).toBe(
      'src/a.ts:1  a service’s key: ghp_a1… (40 characters)',
    );
  });
});

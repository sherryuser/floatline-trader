/**
 * What may not be in this repository: anything of a real person's or a real account's, a secret, a
 * recording of the real Steam, and a font whose licence does not let it be handed on. The tests need
 * values of the same shapes, so what makes one made up is said here, and anything else of its shape is a
 * finding. `scripts/check-contents.ts` runs this over the whole tree.
 *
 * Told by shape, so a match is a question and not a verdict: a new made-up value is added below with
 * what makes it one.
 */
import { createHash } from 'node:crypto';

export interface SourceFile {
  /** From the root of the tree, with forward slashes. */
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface Finding {
  readonly path: string;
  /** Null when it is the file itself. */
  readonly line: number | null;
  readonly rule: string;
  /** The first characters alone: a finding may be a secret, and this is printed. */
  readonly found: string;
}

/** A SteamID is this plus an account number, which is 4,294,967,295 at most. */
const STEAM_BASE = 76_561_197_960_265_728n;
/**
 * Made-up accounts are numbered above this: just under the most there can be, far above any number
 * Steam has given, so that none is somebody's.
 */
const NOBODY_ABOVE = 4_294_000_000n;
const MOST = 4_294_967_295n;
const isNobodys = (account: bigint) => account > NOBODY_ABOVE && account <= MOST;
/** A number as it is written in a text or in code: `4294500004`, `4_294_500_004`, `4_294_500_004n`. */
const numberIn = (digits: string) => BigInt(digits.replaceAll('_', ''));

/** The tokens of the tests' trade links. A real one has eight characters. */
const MADE_UP_LINK_TOKENS: ReadonlySet<string> = new Set([
  'Xq7Lm2Pe',
  'Zz9Yy8Xx',
  'MadeUp12',
  'Zq9-xW_7',
]);

/** Sales nobody made. `FL-ZZ…` is for tests that need several. */
const MADE_UP_REFERENCES = /^FL-(?:7K2M9Q|3HX8PN|Q5WD2R|M9TB4E|ZZ[2-9A-HJKMNP-Z]{4}|XXXXXX)$/;

/** Domains kept for examples and tests (RFC 2606, RFC 6761). */
const EXAMPLE_DOMAIN = /(?:^|\.)(?:example\.(?:com|net|org)|example|test|invalid)$/i;

/** The key that gives a development build of this repository its fixed id, and that id. */
const DEVELOPMENT_KEY_SHA256 = 'e4ed4c6a54fe73767832dcb17bbff0f0cf64c326b269fb21a23ca6c5bbe33fe0';
const DEVELOPMENT_ID = 'mhbfobfdamjahjgdfpofbkfjffahimmp';

/** The three weights of Geist Mono (SIL Open Font License), as shipped. */
const FONTS_ALLOWED: ReadonlySet<string> = new Set([
  '9f1fb60a7c2b9320990c8703c347508e814e010a5958cc610be4b020d18bb0c8',
  '247179b5a0a8baca5f46fd0e031bb7af475a5293ccbaeee21920ecab29806846',
  'bc4ddf8e667b494d0697b871173b71e869fb717330547dd81bf8b04424da567d',
]);
const FONT_NAME = /\.(?:woff2?|ttf|otf|ttc|eot)$/i;
/** How a font file begins: WOFF2, WOFF, OpenType, TrueType and a collection. */
const FONT_STARTS = ['wOF2', 'wOFF', 'OTTO', '\u0000\u0001\u0000\u0000', 'true', 'ttcf'];
/** The only other files that are not text: the toolbar's icons. */
const PICTURES = /^assets\/icons-toolbar\/icon-(?:paused-)?\d+\.png$/;

/** Where an address of this machine belongs: the development build's defaults, and tests. */
const DEVELOPMENT_ADDRESSES =
  /^(?:test\/|e2e\/|scripts\/build\.ts$|src\/manifest\.ts$|src\/build-options\.ts$)/;

/** The JSON a tree of source has. Any other may be a recording. */
const JSON_ALLOWED: ReadonlySet<string> = new Set(['package.json', 'tsconfig.json']);

interface Rule {
  readonly name: string;
  readonly pattern: RegExp;
  /** Whether what matched is one of the values named above. */
  readonly allowed?: (match: RegExpMatchArray, path: string) => boolean;
}

const RULES: readonly Rule[] = [
  {
    name: 'a SteamID',
    pattern: /(?<!\d)7_?6_?5_?6(?:_?\d){13}(?!_?\d)/g,
    // What every account is counted from, as code names it.
    allowed: ([id]) =>
      isNobodys(numberIn(id) - STEAM_BASE) || (id.includes('_') && numberIn(id) === STEAM_BASE),
  },
  {
    name: 'an account number',
    // Beside a name that says it is one, as an answer of Steam's, a page or code gives it.
    pattern:
      /(?:account(?:_?(?:id|number))?(?:_?other)?|miniprofile)\b['"\]]*\s*(?::|={1,3})\s*['"`]?(\d[\d_]*)n?\b/gi,
    allowed: ([, account = '']) => isNobodys(numberIn(account)) || numberIn(account) === MOST,
  },
  {
    name: 'the account of a trade link',
    pattern: /\bpartner=(\d+)(?!\w)/g,
    // One more than there can be is nobody's either: the tests see that it is refused.
    allowed: ([, partner = '']) => isNobodys(BigInt(partner)) || BigInt(partner) === MOST + 1n,
  },
  {
    name: 'the token of a trade link',
    pattern:
      /(?:\btradeoffer\/new\/?[^\s'"`<>]*[?&;]token=|\blink_?token['"]?\s*[:=]\s*['"`])([\w-]{8})(?![\w-])/gi,
    allowed: ([, token = '']) => MADE_UP_LINK_TOKENS.has(token),
  },
  {
    name: 'a Floatline reference',
    pattern: /\b(?:FL|TR|RV)-[2-9A-HJKMNP-Z]{6}\b/g,
    allowed: ([reference]) => MADE_UP_REFERENCES.test(reference),
  },
  { name: 'a Floatline ID', pattern: /\bFID-?\d{9}\b/g },
  // A link the tests put together from made-up parts holds none of these.
  {
    name: 'an inspect link',
    pattern: /\bcsgo_econ_action_preview(?:%20|\s|\+)+(?:[SM]\d+A\d+|[\dA-F]{12})/gi,
  },
  {
    name: 'an email address',
    pattern: /(?<![\w.%+-])(?<!:\/\/[^\s/@]*:)[\w.%+-]+@((?:[a-z\d-]+\.)+[a-z]{2,})\b/gi,
    allowed: ([, domain = '']) => EXAMPLE_DOMAIN.test(domain),
  },
  {
    name: 'a password in an address',
    pattern: /\b[a-z][a-z\d+.-]*:\/\/([^\s/:@'"`]+:[^\s/@'"`]+)@/gi,
    allowed: ([, userinfo]) => userinfo === 'user:pass',
  },
  { name: 'a signed token', pattern: /\beyJ[\w-]{8,}\.[\w-]{8,}/g },
  { name: 'a private key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { name: 'a key of 32 hex digits', pattern: /(?<![\w/+-])[\da-f]{32}(?![\w/+-])/gi },
  {
    name: 'a service’s key',
    pattern:
      /\b(?:sk|pk|rk)_(?:live|test)_\w{8,}|\bsk-[\w-]{16,}|\bgh[pousr]_\w{20,}|\bgithub_pat_\w{20,}|\bnpm_\w{30,}|\bAKIA[A-Z\d]{16}\b|\bAIza[\w-]{30,}|\bxox[abprs]-[\w-]{10,}/g,
  },
  { name: 'a Floatline token', pattern: /\bflxe_[\w-]{43}(?![\w-])/g },
  {
    name: 'a manifest’s key',
    pattern: /\bMII[A-Za-z\d+/]{100,}={0,2}/g,
    allowed: ([key]) => createHash('sha256').update(key).digest('hex') === DEVELOPMENT_KEY_SHA256,
  },
  {
    name: 'an extension’s id',
    pattern: /(?<![a-z\d])[a-p]{32}(?![a-z\d])/g,
    allowed: ([id]) => id === DEVELOPMENT_ID,
  },
  { name: 'a font inside a text', pattern: /\bdata:(?:application\/(?:x-)?)?font[^,\s'"]*,/gi },
  // Not `process.env`, which reads what a test run is told.
  { name: 'a file of settings', pattern: /(?<![\w)\]?])\.e(?:nv)\b/g },
  {
    name: 'an address of this machine',
    pattern: /\blocal(?:host)\b/gi,
    allowed: (_match, path) => DEVELOPMENT_ADDRESSES.test(path),
  },
  {
    name: 'an address on a private network',
    pattern:
      /(?<![\d.])(?:10(?:\.\d{1,3}){3}|(?:192\.168|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2})(?![\d.])/g,
    allowed: (_match, path) => path.startsWith('test/'),
  },
  { name: 'a folder of somebody’s', pattern: /(?:\/Users|\/home|C:\\Users)[/\\]\w+/g },
];

function shown(text: string): string {
  return text.length <= 6 ? text : `${text.slice(0, 6)}… (${String(text.length)} characters)`;
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The file as text, or null when it is not text. */
export function textOf({ bytes }: SourceFile): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text.includes('\u0000') ? null : text;
  } catch {
    return null;
  }
}

/** Every place a pattern is found in a text, with its line. */
export function placesOf(text: string, pattern: RegExp) {
  return [...text.matchAll(pattern)].map((match) => ({
    match,
    line: text.slice(0, match.index).split('\n').length,
  }));
}

function fileFindings(file: SourceFile, isText: boolean): readonly Finding[] {
  const { path, bytes } = file;
  const name = path.split('/').at(-1) ?? path;
  const finding = (rule: string): Finding => ({ path, line: null, rule, found: name });
  const start = String.fromCharCode(...bytes.subarray(0, 4));
  if (FONT_NAME.test(name) || FONT_STARTS.includes(start)) {
    return FONTS_ALLOWED.has(sha256(bytes)) ? [] : [finding('a font')];
  }
  if (/(?:^|\/)record(?:ed|ings?)\//i.test(path) || /\.har$/i.test(name)) {
    return [finding('a recording')];
  }
  if (/^\.e(?:nv)/i.test(name)) return [finding('a file of settings')];
  if (/\.json$/i.test(name) && !JSON_ALLOWED.has(path)) return [finding('a recording')];
  return isText || PICTURES.test(path) ? [] : [finding('a file that is not text')];
}

/** Everything in these files that may not be here; empty when there is nothing. */
export function forbiddenIn(files: readonly SourceFile[]): readonly Finding[] {
  return files.flatMap((file) => {
    const { path } = file;
    const text = textOf(file);
    return [
      ...fileFindings(file, text !== null),
      ...(text === null ? [] : RULES).flatMap(({ name, pattern, allowed }) =>
        placesOf(text ?? '', pattern).flatMap(({ match, line }) =>
          allowed?.(match, path) === true
            ? []
            : [{ path, line, rule: name, found: shown(match[0]) }],
        ),
      ),
    ];
  });
}

export function said({ path, line, rule, found }: Finding): string {
  return `${path}${line === null ? '' : `:${String(line)}`}  ${rule}: ${found}`;
}

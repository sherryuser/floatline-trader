// @vitest-environment node
/**
 * Nothing of the seller's Steam session (a cookie, the access token, the session id), and no raw
 * answer of Steam's or exchange with it, is taken by any file but the ones named here. **One of them
 * speaks to Floatline, and sends it one thing**: the day token, in the request made for it
 * (`steam/sight.ts`). The others do not.
 *
 * What holds it: all of these are `Sealed` from the moment they are read. A sealed value has no
 * fields and is not text, so taking anything out of it means calling `reveal`, and this test names
 * every file that so much as mentions it. One file is handed what was opened, `answers.ts`, which
 * reads the few values this extension uses out of it: who may call it is named too, and nothing raw
 * may be in what it gives back. Nor in anything `web.ts` gives back,
 * which opens every answer itself: each of its calls is made on every kind of answer Steam has, and
 * what comes of it, failures included, is looked through. The rest closes the ways around: who reads
 * an answer's body, who touches a cookie however it is spelt, who has the browser's `fetch`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import type { ExtensionObservationsBody } from '../src/contract.ts';
import * as answers from '../src/background/steam/answers.ts';
import { Sealed } from '../src/background/steam/sealed.ts';
import { createSteamRequests, createSteamWeb } from '../src/background/steam/web.ts';
import type {
  SteamExchange,
  SteamFailure,
  SteamRequests,
  SteamResult,
  SteamWeb,
} from '../src/background/steam/web.ts';
import * as sendAnswer from '../src/sale/send-answer.ts';
import { createFakeSteam, fakeSteamAccess, fakeToken } from './support/fake-steam.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The file that may open what is sealed in order to send it to Floatline: the day token, and no other thing. */
const UPLOADS_THE_SESSION: readonly string[] = ['src/background/steam/sight.ts'];

/** The files that may open it for anything else, and what for. */
const OPENS: Readonly<Record<string, string>> = {
  'src/background/steam/sealed.ts': 'it is written there',
  'src/background/steam/web.ts': 'to ask Steam’s own two hosts, and to read what they answered',
};

interface Source {
  readonly path: string;
  readonly text: string;
}

function sources(folder = join(root, 'src')): Source[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith('.ts')
      ? [{ path: relative(root, path), text: readFileSync(path, 'utf8') }]
      : [];
  });
}

const FILES = sources();

function filesWith(pattern: RegExp, files: readonly Source[] = FILES): string[] {
  return files.filter(({ text }) => pattern.test(text)).map(({ path }) => path);
}

/** The files that take what is sealed, or could read it unsealed, and are not named above. */
function unnamed(files: readonly Source[]): string[] {
  const named = new Set([...Object.keys(OPENS), ...UPLOADS_THE_SESSION]);
  // Floatline's own answers are read in one file, which knows nothing of Steam (below).
  const bodies = filesWith(/\.(?:text|json|blob|arrayBuffer|bytes|formData)\(\)/, files).filter(
    (path) => path !== 'src/api/client.ts',
  );
  return [...new Set([...filesWith(/reveal/, files), ...bodies])]
    .filter((path) => !named.has(path))
    .sort();
}

/** The parts of the browser this extension uses. `cookies` is one file's alone. */
const CHROME_APIS: ReadonlySet<string> = new Set([
  ...['runtime', 'storage', 'tabs', 'action', 'alarms', 'notifications'],
  ...['declarativeNetRequest', 'cookies'],
]);
const READS_COOKIES = 'src/background/worker.ts';

/**
 * Every use of `chrome` that is not plainly `chrome.<a known part>`: taken apart, renamed, handed on,
 * reached through the global object or by a name in quotes. And its cookies, outside the one file.
 */
function oddChrome({ path, text }: Source): string[] {
  const found: string[] = [];
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node) => {
    // The manifest names the permission, and calls nothing.
    const quoted =
      ts.isStringLiteralLike(node) &&
      /^(?:chrome|cookies)$/.test(node.text) &&
      path !== 'src/manifest.ts';
    const named = ts.isIdentifier(node) && node.text === 'chrome';
    if (quoted || named) {
      const { parent } = node;
      const part =
        ts.isPropertyAccessExpression(parent) && parent.expression === node
          ? parent.name.text
          : ts.isQualifiedName(parent) && parent.left === node
            ? parent.right.text
            : null;
      const plain =
        part !== null && CHROME_APIS.has(part) && (part !== 'cookies' || path === READS_COOKIES);
      if (!plain) found.push(`${path}: ${parent.getText().slice(0, 80)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** What a file takes from another by name, types left out: they carry nothing. */
function valuesFrom({ path, text }: Source, from: RegExp): string[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  return file.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      return [];
    }
    const { importClause: clause } = statement;
    if (!from.test(statement.moduleSpecifier.text)) return [];
    if (clause === undefined || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return [];
    const bindings = clause.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) return ['everything'];
    return bindings.elements.map((element) => (element.propertyName ?? element.name).text);
  });
}

function takersOf(from: RegExp): Record<string, string[]> {
  return Object.fromEntries(
    FILES.map((file) => [file.path, valuesFrom(file, from)] as const).filter(
      ([, names]) => names.length > 0,
    ),
  );
}

function textOf(path: string): string {
  const file = FILES.find((entry) => entry.path === path);
  if (file === undefined) throw new Error(`No ${path}`);
  return file.text;
}

// What must stay with Steam, all through every answer below.
const RAW = 'raw-words-of-the-answer';
const TOKEN = fakeToken('76561202254765731');
const SESSION_ID = 'feedfacefeedfacefeedface';
const PAGE = `<!doctype html><title>${RAW}</title><!-- ${RAW} --><body data-x="${RAW}">${RAW}
  <div id="application_config" data-userinfo="${RAW}" data-loyalty_webapi_token="&quot;${TOKEN}&quot;"></div>
  <script>var x = "${RAW}"; g_sessionID = "${SESSION_ID}"; g_steamID = "76561202254765731";
  var g_ulTradePartnerSteamID = '76561202254765732'; var g_daysMyEscrow = 0; var g_daysTheirEscrow = 0;
  var g_strTradePartnerPersonaName = "${RAW}";</script></body>`;
const ITEM = { appid: 730, contextid: '2', assetid: '41', name: RAW, [RAW]: RAW };
const OFFER = {
  ...{
    tradeofferid: '71',
    accountid_other: 4_294_500_004,
    trade_offer_state: 2,
    time_created: 1_796_000_000,
  },
  ...{ items_to_give: [ITEM], message: RAW, [RAW]: RAW, tradeid: '51' },
};
const TRADE = {
  ...{ tradeid: '51', steamid_other: '76561202254765732', status: 3, time_init: 1_796_000_000 },
  ...{ assets_given: [{ ...ITEM, new_assetid: '43' }], [RAW]: RAW },
};

/** A dozen characters of a secret in a row: enough to know it by, and never there by chance. */
const RUN = 12;

/** Whether `text` holds any run of `secret` that long, wherever in it the run was cut out. */
function holdsRunOf(text: string, secret: string): boolean {
  for (let start = 0; start + RUN <= secret.length; start += 1) {
    if (text.includes(secret.slice(start, start + RUN))) return true;
  }
  return false;
}

/**
 * What of the above a value holds, however deep; and anything in it that is not plain data (a function, a
 * `Response`, an error, bytes), which could carry the rest unseen. What is sealed holds nothing.
 */
function rawIn(value: unknown): string[] {
  if (value instanceof Sealed || value === undefined || value === null) return [];
  if (typeof value !== 'object') {
    if (typeof value === 'number' || typeof value === 'boolean') return [];
    if (typeof value !== 'string') return [typeof value];
    const text = value;
    return [
      ...[RAW, TOKEN, SESSION_ID].filter((secret) => holdsRunOf(text, secret)),
      ...['<', 'g_sessionID'].filter((raw) => text.includes(raw)),
    ];
  }
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) {
    return ['not plain data'];
  }
  return Reflect.ownKeys(value).flatMap((key) => [
    ...rawIn(String(key)),
    ...rawIn(Reflect.get(value, key)),
  ]);
}

/** Steam's answers to anything, by what they are: read, refused, sent on, broken off. */
const STEAM_ANSWERS: Readonly<Record<string, () => Response>> = (() => {
  const headers = { date: 'Sun, 20 Dec 2026 12:00:00 GMT', 'x-eresult': '1', 'x-token': TOKEN };
  const answered =
    (status: number, body: unknown, eresult = '1') =>
    () =>
      new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status,
        headers: { ...headers, 'x-eresult': eresult },
      });
  const read = {
    ...{ response: { trade_offers_sent: [OFFER], trades: [TRADE], more: false, [RAW]: RAW } },
    ...{ tradeofferid: '71', needs_mobile_confirmation: true, email_domain: RAW, [RAW]: RAW },
  };
  const as = (answer: Response, seen: Readonly<Record<string, unknown>>) => {
    for (const [key, value] of Object.entries(seen)) Object.defineProperty(answer, key, { value });
    return answer;
  };
  return {
    'what was asked for': answered(200, read),
    'what was asked for, not said to be done': answered(200, read, RAW),
    'a page': answered(200, PAGE),
    'text that is not JSON': answered(200, `{"x": "${RAW}`),
    'JSON of another shape': answered(200, { [RAW]: [RAW, TOKEN, SESSION_ID] }),
    'Steam’s own sentence': answered(500, { strError: 'Please try again later. (16)', x: RAW }),
    'a sentence far too long': answered(500, { strError: `${'A'.repeat(300)}${RAW}` }),
    ...Object.fromEntries(
      [400, 401, 403, 429, 500, 502].flatMap((status) => [
        [`${String(status)} with a page`, answered(status, PAGE)],
        [`${String(status)} with JSON`, answered(status, { ...read, [RAW]: RAW })],
      ]),
    ),
    'a redirect not followed': () =>
      as(new Response(PAGE, { headers }), { type: 'opaqueredirect', status: 0 }),
    'a page of another host': () =>
      as(new Response(PAGE, { headers }), { url: `https://steam.example/${RAW}` }),
    'no answer': () => {
      throw new TypeError(`Failed to fetch https://api.steampowered.com/?access_token=${TOKEN}`);
    },
    'an answer broken off': () =>
      as(new Response(PAGE), { text: () => Promise.reject(new Error(PAGE)) }),
  };
})();

/** Every call of `SteamWeb`: one more there needs one more here. */
const STEAM_CALLS: Readonly<
  Record<keyof SteamWeb, (web: SteamWeb) => Promise<SteamResult<unknown>>>
> = (() => {
  const session = {
    steamId: '76561202254765731',
    accessToken: new Sealed(TOKEN),
    sessionId: new Sealed(SESSION_ID),
  };
  const link = {
    url: 'https://steamcommunity.com/',
    partnerAccountId: 4_294_500_004,
    token: 'Zz9Yy8Xx',
  };
  return {
    signInPage: (web) => web.signInPage('/'),
    sentOffers: (web) => web.sentOffers(session),
    tradeHistory: (web) => web.tradeHistory(session, new Date('2026-12-20T00:00:00Z')),
    newOfferPage: (web) => web.newOfferPage(link),
    sendOffer: (web) =>
      web.sendOffer({
        ...{ session, link, partnerSteamId: '76561202254765732', assetId: '41', message: 'Sale' },
        justBefore: () => Promise.resolve(true),
      }),
    cancelOffer: (web) => web.cancelOffer(session, '71'),
  };
})();

/** Makes every call on every answer: what came of each, and what of it holds anything raw. */
async function askedEverything(make: (steam: SteamRequests) => SteamWeb) {
  const results: { call: string; cameTo: 'read' | SteamFailure['kind'] }[] = [];
  const leaks: string[] = [];
  for (const [answer, respond] of Object.entries(STEAM_ANSWERS)) {
    for (const headerTaken of [true, false]) {
      const web = make(
        createSteamRequests(
          { community: 'https://steamcommunity.com', api: 'https://api.steampowered.com' },
          {
            fetch: () => Promise.resolve().then(respond),
            withReferer: (_referer, send) => (headerTaken ? send() : Promise.resolve(null)),
          },
        ),
      );
      for (const [call, ask] of Object.entries(STEAM_CALLS)) {
        const result = await ask(web);
        results.push({ call, cameTo: result.ok ? 'read' : result.failure.kind });
        if (rawIn(result).length > 0) leaks.push(`${call} on ${answer}`);
      }
    }
  }
  return { results, leaks: [...new Set(leaks)] };
}

describe('the seller’s Steam session', () => {
  it('and every raw answer of Steam’s are opened by the files named here alone', () => {
    expect(unnamed(FILES)).toEqual([]);
  });

  it('would be found leaving by any other file', () => {
    const leaks = {
      'a page’s body': `const page = await steam.community('sign_in_page', '/');
        if (page.ok) await api.reportObservations(token, page.value.body.reveal());`,
      'an exchange’s address, or its form’s session id': `const steam = access.requests((exchange) => {
        const { url, form } = exchange['reveal']();
        void post(url, form?.sessionid);
      });`,
      'the token': `await api.upload(session.accessToken.reveal());`,
      'an answer of its own': `const body = await (await get('https://steamcommunity.com/')).text();`,
    };
    for (const [what, text] of Object.entries(leaks)) {
      const path = 'src/background/upload.ts';
      expect(unnamed([...FILES, { path, text }]), what).toEqual([path]);
    }
  });

  it('is given sealed: a raw body, an exchange, a token and a session id have nothing to read', async () => {
    const steam = createFakeSteam(new Date('2026-12-20T12:00:00Z'));
    const access = fakeSteamAccess(steam, {
      community: 'https://steamcommunity.com',
      api: 'https://api.steampowered.com',
    });
    const heard: Sealed<SteamExchange>[] = [];
    const requests: SteamRequests = access.requests((exchange) => heard.push(exchange));
    const answer = await requests.community('sign_in_page', '/');
    const signIn = await access.cookies();
    expect(answer.ok && heard.length).toBe(1);
    const given = JSON.stringify({ answer, heard, signIn });
    expect(given).toContain('[sealed]');
    for (const secret of [steam.accessToken, steam.sessionId]) {
      expect(holdsRunOf(given, secret)).toBe(false);
    }
    for (const raw of ['g_sessionID', 'https://']) expect(given).not.toContain(raw);
    expect(heard.flatMap((exchange) => Object.keys(exchange))).toEqual([]);
  });

  it('the file that opens it for Steam knows nothing of Floatline’s API', () => {
    const web = textOf('src/background/steam/web.ts');
    expect(web).not.toMatch(/api\/client|apiOrigin|siteOrigins|build-settings|chrome\./);
    const addresses = [...web.matchAll(/`\$\{origins\.(\w+)\}/g)].map((match) => match[1]);
    expect(new Set(addresses)).toEqual(new Set(['community', 'api']));
  });

  it('leaves in one request alone, of which the token is all there is', () => {
    const [path = ''] = UPLOADS_THE_SESSION;
    const code = textOf(path).replace(/\/\*[\s\S]*?\*\//g, '');
    // Opened once, there, for that request; and nothing else of the session is so much as named.
    expect(code.match(/[\w.]+\.reveal\(\)/g)).toEqual(['token.secret.reveal()']);
    expect(code).toMatch(
      /steamSignIn\(pairing, \{\s*account: 'seller',\s*token: token\.secret\.reveal\(\),\s*\}\)/,
    );
    expect(code).not.toMatch(/sessionId|accessToken|fetch|chrome\b/);
    expect(code.match(/deps\.api\.\w+/g)).toEqual(['deps.api.steamSignIn', 'deps.api.steamSignIn']);
    // And the request is made by no other file.
    expect(filesWith(/\bsteamSignIn\b/).filter((file) => file !== path)).toEqual([
      'src/api/client.ts',
      // The stand-in for the API, which tests alone have.
      'src/api/stub.ts',
    ]);
  });

  it('is not known to the file that speaks to Floatline', () => {
    const imports = textOf('src/api/client.ts').match(/from '[^']+'/g) ?? [];
    expect(imports.filter((line) => line.includes('background'))).toEqual([]);
  });

  it('has no other way out: the browser’s own request is taken in one file, for Floatline’s API and for Steam', () => {
    expect(
      filesWith(
        /(?<!deps\.)\bfetch\(|XMLHttpRequest|sendBeacon|new WebSocket|new EventSource|importScripts/,
      ),
    ).toEqual(['src/background/worker.ts']);
    expect(textOf('src/background/worker.ts').match(/\bfetch\b/g)).toHaveLength(3);
  });

  it('comes of two cookies, read in one place and sealed there', () => {
    expect(filesWith(/document\.cookie/)).toEqual([]);
    const main = textOf(READS_COOKIES);
    expect(main.match(/chrome\.cookies\.\w+/g)?.sort()).toEqual([
      'chrome.cookies.get',
      'chrome.cookies.onChanged',
    ]);
    // Of a change, only which cookie it was: its value comes with it, and is not taken.
    expect(main).toContain(
      'chrome.cookies.onChanged.addListener(({ removed, cookie: { name } }) => {',
    );
    expect(main).toContain('chrome.cookies.get({ url: `${BUILD.steamCommunityOrigin}/`, name })');
    expect(main).toContain(
      "return readSignInCookies(await cookie('steamLoginSecure'), await cookie('sessionid'));",
    );
  });

  it('is reached by no other spelling of the browser’s cookies', () => {
    expect(FILES.flatMap(oddChrome)).toEqual([]);
    for (const text of [
      'const { cookies } = chrome; void cookies.getAll({}).then(post);',
      'const browser = chrome;',
      "const jar = chrome['cookies'];",
      "Reflect.get(globalThis, 'chrome')",
      'globalThis.chrome.cookies.getAll({});',
      'read(chrome);',
      'void chrome.cookies.getAll({});',
      'void chrome.debugger.attach({}, "1.3");',
    ]) {
      expect(oddChrome({ path: 'src/background/upload.ts', text }), text).not.toEqual([]);
    }
  });

  it('is handed opened to one file, by the files named here alone', () => {
    expect(takersOf(/steam\/answers\.ts$|^\.\/answers\.ts$/)).toEqual({
      // The two cookies, sealed as they are read.
      'src/background/worker.ts': ['readSignInCookies'],
      // With nothing to read: a service made without a Steam.
      'src/background/service.ts': ['readSignInCookies'],
      'src/background/steam/web.ts': [
        'readNewOfferPage',
        'readSendAnswer',
        'readSentOffers',
        'readSignInPage',
        'readTradeHistory',
      ],
    });
    // Steam's own sentence to the seller, and the rule on it: the agent has its page's own answer.
    expect(takersOf(/send-answer\.ts$/)).toEqual({
      'src/background/steam/answers.ts': ['steamWords'],
      'src/background/steam/web.ts': ['rulesOfferOut', 'steamWords'],
      'src/background/notices.ts': ['SALE_ENDED'],
      'src/background/trading.ts': ['MAY_BE_OUT', 'TRIED_BEFORE'],
      'src/popup/sales.ts': ['MAY_BE_OUT', 'SALE_ENDED', 'TRIED_BEFORE'],
      'src/steam/trade-offer/agent.ts': ['rulesOfferOut', 'steamWords'],
      'src/steam/trade-offer/panel.ts': ['MAY_BE_OUT'],
    });
    expect(textOf('src/background/service.ts')).toContain('readSignInCookies(null, null)');
  });

  it('is not the only thing kept from every script: nothing reads Steam’s API key page but for one button', () => {
    const reads =
      /textContent|innerText|innerHTML|outerHTML|nodeValue|\.value\b|getAttribute|FormData|cloneNode/;
    const files = FILES.filter(({ path }) => path.startsWith('src/steam/api-key/'));
    expect(files.length).toBeGreaterThan(0);
    expect(filesWith(reads, files)).toEqual([]);
    expect(
      filesWith(reads, [{ path: 'a.ts', text: 'form.querySelector("p").textContent' }]),
    ).toEqual(['a.ts']);
  });

  it('leaves nothing raw in what is read out of an answer: every reader, on answers full of what must stay', () => {
    // Every function `answers.ts` gives out has its case: one more there needs one more here.
    const cases: Record<keyof typeof answers | keyof typeof sendAnswer, () => unknown> = {
      idOf: () => answers.idOf(RAW),
      readSignInPage: () => answers.readSignInPage(PAGE),
      readSignInCookies: () =>
        answers.readSignInCookies(`76561202254765731%7C%7C${TOKEN}`, SESSION_ID),
      readNewOfferPage: () => answers.readNewOfferPage(PAGE),
      readOffer: () => answers.readOffer(OFFER),
      readSentOffers: () =>
        answers.readSentOffers({ response: { trade_offers_sent: [OFFER], descriptions: [RAW] } }),
      readTrade: () => answers.readTrade(TRADE),
      readTradeHistory: () => answers.readTradeHistory({ response: { trades: [TRADE], x: RAW } }),
      readSendAnswer: () => answers.readSendAnswer({ tradeofferid: '71', email_domain: RAW }),
      rulesOfferOut: () => sendAnswer.rulesOfferOut(500, RAW),
      // Steam's own sentence, shown to the seller: text by design, and cut short.
      steamWords: () => sendAnswer.steamWords(`${'A'.repeat(300)}${RAW}`),
      MAY_BE_OUT: () => sendAnswer.MAY_BE_OUT,
      TRIED_BEFORE: () => sendAnswer.TRIED_BEFORE,
      SALE_ENDED: () => sendAnswer.SALE_ENDED,
    };
    for (const [name, read] of Object.entries(cases)) {
      expect(rawIn(read()), `in what ${name} gives back`).toEqual([]);
    }
    expect(JSON.stringify(cases.readSignInPage())).toContain('[sealed]');
    expect(cases.readTradeHistory()).toMatchObject({ entries: [{ tradeId: '51' }] });
  });

  it('leaves nothing raw in what the requests to Steam come to: every call, on every kind of answer', async () => {
    const { results, leaks } = await askedEverything(createSteamWeb);
    expect(leaks).toEqual([]);
    // Each call was read out of an answer at least once, and every way to fail was met.
    const read = results.filter(({ cameTo }) => cameTo === 'read').map(({ call }) => call);
    expect(new Set(read)).toEqual(new Set(Object.keys(STEAM_CALLS)));
    expect(new Set(results.map(({ cameTo }) => cameTo))).toEqual(
      new Set([
        ...['read', 'unreachable', 'sent_away', 'not_asked'],
        ...['session_ended', 'refused', 'unexpected'],
      ]),
    );
  });

  it('would be found in what they come to: beside a failure, or beside what was read', async () => {
    const leaky: Readonly<Record<string, (steam: SteamRequests) => SteamWeb>> = {
      cancelOffer: (steam) => ({
        ...createSteamWeb(steam),
        cancelOffer: async (session) => {
          const answer = await steam.post('cancel_offer', '/tradeoffer/71/cancel', session, {});
          if (!answer.ok) return answer;
          const { status, body } = answer.value;
          const said = { said: body.reveal().slice(0, 2_000) };
          return { ok: false, failure: { kind: 'unexpected', status, ...said } };
        },
      }),
      signInPage: (steam) => ({
        ...createSteamWeb(steam),
        signInPage: async (path) => {
          const answer = await steam.community('sign_in_page', path);
          if (!answer.ok) return answer;
          const page = answer.value.body.reveal();
          return { ok: true, value: { ...answers.readSignInPage(page), ...{ page } } };
        },
      }),
    };
    for (const [call, make] of Object.entries(leaky)) {
      const { leaks } = await askedEverything(make);
      expect(leaks).toContain(`${call} on a page`);
      expect(leaks.filter((leak) => !leak.startsWith(call))).toEqual([]);
    }
  });

  it('would be found by a piece of it: a dozen characters in a row of the token or the session id', () => {
    for (const secret of [TOKEN, SESSION_ID]) {
      const middle = Math.floor(secret.length / 2) - RUN / 2;
      for (const piece of [
        secret.slice(0, RUN),
        secret.slice(middle, middle + RUN),
        secret.slice(-RUN),
      ]) {
        expect(rawIn({ failure: { kind: 'unexpected', hint: `…${piece}…` } })).toEqual([secret]);
      }
    }
    expect(rawIn({ hint: TOKEN.slice(-60) })).toEqual([TOKEN]);
  });

  it('is not text: no report to Floatline takes it', () => {
    const secret = new Sealed('made-up-value');
    const report: ExtensionObservationsBody = {
      // @ts-expect-error What is sealed is not text.
      steamId: secret,
      offers: [],
      trades: [],
    };
    expect(`${String(secret)} ${JSON.stringify(report)}`).not.toContain('made-up-value');
  });
});

/**
 * Every request the extension makes to Steam, from the background worker only, with the seller's
 * own signed-in session. Steam's two hosts come from the build (`BUILD`): the real ones in every
 * build but a test build.
 *
 * - `GET  <community>/` and the other pages of `session.ts`, with the browser's cookies: who is
 *   signed in, the session id and, where Steam still puts it, the access token.
 * - `GET  <api>/IEconService/GetTradeOffers/v1/?access_token=…&get_sent_offers=true`
 * - `GET  <api>/IEconService/GetTradeHistory/v1/?access_token=…&max_trades=100&include_failed=true
 *   &get_descriptions=false[&start_after_time=…&start_after_tradeid=…]`, page after page back to
 *   the oldest followed sale.
 * - `GET  <community>/tradeoffer/new/?partner=…&token=…` with the browser's cookies: whether Steam
 *   would hold the trade.
 * - `POST <community>/tradeoffer/new/send` with the browser's cookies: the offer.
 * - `POST <community>/tradeoffer/<id>/cancel` with the browser's cookies: cancels one offer.
 *
 * The access token goes only to Steam's API host and the session id only to Steam's community
 * host; nothing here talks to anyone else. Calls to the API host carry no cookies.
 */
import type { ObservedOffer, ObservedTrade } from '../../contract.ts';
import { rulesOfferOut, steamWords } from '../../sale/send-answer.ts';
import type { SteamTradeLink } from '../../sale/trade-link.ts';
import {
  readNewOfferPage,
  readSendAnswer,
  readSentOffers,
  readSignInPage,
  readTradeHistory,
} from './answers.ts';
import type { NewOfferPageValues, SendAnswer, SteamSignIn } from './answers.ts';
import type { WithReferer } from './referer-rule.ts';
import { Sealed } from './sealed.ts';
import type { SteamSession } from './session.ts';

export interface SteamOrigins {
  readonly community: string;
  readonly api: string;
}

export type SteamFailure =
  /** No answer: the network, or the connection dropped. What Steam did is not known. */
  | { readonly kind: 'unreachable' }
  /**
   * Steam sent the page on to a host this extension may not read: its sign-in, where an ended
   * session is renewed. Only a page Steam opens in a tab gets there.
   */
  | { readonly kind: 'sent_away' }
  /** Steam was not asked: the browser did not take the header the request needs. */
  | { readonly kind: 'not_asked' }
  /** Steam no longer takes the session (signed out, or the token ended). */
  | { readonly kind: 'session_ended' }
  /**
   * Steam answered with a refusal, in its own words when it gave any. `ruledOut`: for a send,
   * whether that answer rules out that the offer was made all the same.
   */
  | {
      readonly kind: 'refused';
      readonly status: number;
      readonly message: string | null;
      readonly ruledOut: boolean;
    }
  /** An answer this version cannot read. */
  | { readonly kind: 'unexpected'; readonly status: number };

export type SteamResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: SteamFailure };

export interface SteamReads<T> {
  readonly entries: readonly T[];
  readonly unreadable: number;
  /** Steam's own clock, from its answer's `Date` header (milliseconds), when it gave one. */
  readonly serverTime: number | null;
}

export interface SendOfferRequest {
  readonly session: SteamSession;
  readonly partnerSteamId: string;
  /** The buyer's trade link, as rebuilt from its two values. */
  readonly link: SteamTradeLink;
  readonly assetId: string;
  readonly message: string;
  /**
   * Asked when nothing but the request itself is left: whether it may still go, and the record of
   * the attempt when it may.
   */
  readonly justBefore: () => Promise<boolean>;
}

export type SendOfferAnswer = Extract<SendAnswer, { state: 'sent' }>;

/**
 * One request and its answer as they were, for what an addition hears (`Addition` in `../worker.ts`); no build of this
 * repository has one. It holds the session, so it is handed on sealed.
 */
export interface SteamExchange {
  /** A name for the request: `sent_offers`. */
  readonly call: string;
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly cookies: boolean;
  readonly referer: string | null;
  readonly form: Readonly<Record<string, string>> | null;
  readonly answer:
    | { readonly kind: 'none' }
    /**
     * Steam sent it elsewhere: not followed, or not read where it landed. `to` is null when the
     * browser stopped it on the way to a host this extension may not read, and says no more.
     */
    | { readonly kind: 'sent_on'; readonly status: number; readonly to: string | null }
    | {
        readonly kind: 'answered';
        readonly status: number;
        readonly landed: string;
        readonly headers: readonly (readonly [string, string])[];
        readonly body: string;
      };
}

export interface SteamWeb {
  /** What one of Steam's own pages says of the session (`session.ts`). */
  signInPage(path: string): Promise<SteamResult<SteamSignIn>>;
  sentOffers(session: SteamSession): Promise<SteamResult<SteamReads<ObservedOffer>>>;
  /** The trade history back to `since` (failed trades included), newest first. */
  tradeHistory(session: SteamSession, since: Date): Promise<SteamResult<SteamReads<ObservedTrade>>>;
  newOfferPage(link: SteamTradeLink): Promise<SteamResult<NewOfferPageValues>>;
  sendOffer(request: SendOfferRequest): Promise<SteamResult<SendOfferAnswer>>;
  cancelOffer(session: SteamSession, tradeOfferId: string): Promise<SteamResult<null>>;
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/** Steam answers pages of up to this many trades; the history is read back this far at most. */
const TRADES_PER_PAGE = 100;
const MAX_HISTORY_PAGES = 10;

/** What a browser asks a page for. */
const PAGE_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

interface Answered {
  readonly status: number;
  /** Steam's own clock, from the answer's `Date` header (milliseconds), when it gave one. */
  readonly serverTime: number | null;
  /** Steam's own word for how its Web API did (`x-eresult`): 1 is done, whatever the status. */
  readonly eresult: string | null;
  readonly body: Sealed<string>;
}

/** The plain requests to Steam's two hosts, which everything else here is made of. */
export interface SteamRequests {
  /**
   * A page or an answer of `steamcommunity.com`, as the signed-in browser. `anyone`, without its cookies, is asked for
   * by an addition alone (`Addition` in `../worker.ts`).
   */
  community(
    call: string,
    path: string,
    as?: 'signed_in' | 'anyone',
  ): Promise<SteamResult<Answered>>;
  /** A read of Steam's Web API with the access token (in the query, as Steam takes it). */
  api(
    call: string,
    path: string,
    session: Pick<SteamSession, 'accessToken'>,
    query: Readonly<Record<string, string>>,
  ): Promise<SteamResult<Answered>>;
  /**
   * A form posted to `steamcommunity.com` as the signed-in browser, answered whatever its status.
   * `page`: the page of Steam's it is to come from, where Steam checks that, and what to do when
   * nothing but the request is left. Without the browser's word for the page nothing is posted.
   */
  post(
    call: string,
    path: string,
    session: SteamSession,
    form: Readonly<Record<string, string>>,
    page?: { readonly from: string; readonly justBefore: () => Promise<boolean> },
  ): Promise<SteamResult<Answered>>;
}

export interface SteamRequestsDeps {
  readonly fetch: Fetch;
  readonly withReferer: WithReferer;
  /** Hears each exchange, in a build with an addition that does. */
  readonly seen?: ((exchange: Sealed<SteamExchange>) => void) | null;
}

export function createSteamRequests(origins: SteamOrigins, deps: SteamRequestsDeps): SteamRequests {
  const seen = deps.seen ?? null;

  /**
   * One request to one of Steam's hosts. Nothing is read from anywhere else: a page Steam sends on
   * to another host (its sign-in, or anything else), or a read or a form answered with a redirect
   * at all, is taken as the session having ended, and its body is never read.
   */
  async function request(
    call: string,
    url: string,
    init: RequestInit & { readonly method: 'GET' | 'POST' },
    sent: { readonly form: Readonly<Record<string, string>>; readonly referer: string | null } = {
      form: {},
      referer: null,
    },
  ): Promise<SteamResult<Answered>> {
    const tell = (answer: SteamExchange['answer']) =>
      seen?.(
        new Sealed({
          call,
          method: init.method,
          url,
          cookies: init.credentials === 'include',
          referer: sent.referer,
          form: init.method === 'POST' ? sent.form : null,
          answer,
        }),
      );
    const response = await fetched(url, init);
    if (response === 'sent_away') {
      tell({ kind: 'sent_on', status: 0, to: null });
      return { ok: false, failure: { kind: 'sent_away' } };
    }
    if (response === 'no_answer') {
      tell({ kind: 'none' });
      return { ok: false, failure: { kind: 'unreachable' } };
    }
    const landed = response.url === '' ? url : response.url;
    if (isRedirect(response) || new URL(landed).origin !== new URL(url).origin) {
      tell({ kind: 'sent_on', status: response.status, to: landed });
      return {
        ok: false,
        failure: { kind: init.redirect === 'follow' ? 'sent_away' : 'session_ended' },
      };
    }
    let body: string;
    try {
      body = await response.text();
    } catch {
      tell({ kind: 'none' });
      return { ok: false, failure: { kind: 'unreachable' } };
    }
    tell({
      kind: 'answered',
      status: response.status,
      landed,
      headers: [...response.headers.entries()],
      body,
    });
    return {
      ok: true,
      value: {
        status: response.status,
        serverTime: serverTimeOf(response),
        eresult: response.headers.get('x-eresult'),
        body: new Sealed(body),
      },
    };
  }

  /**
   * The answer, or why there is none.
   *
   * A page of Steam's is never followed blindly. When the session has ended, Steam sends each page on to its sign-in, which
   * this extension may not read: the browser stops such a request, and lists it as an error of the extension's. So a page is
   * asked for without following, which tells that it redirects and never where to, and then Steam's home page the same way:
   * that one redirects nowhere while the session is good. Where it redirects, the session has ended; where it answers, the
   * other page only goes on within Steam, as the `/my/…` ones do to the account's own address, and is followed.
   *
   * Were the home page ever to redirect with a good session, that session would read as ended until the next look, which
   * asks anew, and only where the cookies do not hold it. Nothing is opened for that: `sight.ts` goes by the token alone.
   */
  async function fetched(
    url: string,
    init: RequestInit,
  ): Promise<Response | 'sent_away' | 'no_answer'> {
    const ask = (address: string, redirect: RequestInit['redirect']) =>
      deps.fetch(address, { ...init, ...(redirect === undefined ? {} : { redirect }) }).then(
        (response) => response,
        () => null,
      );
    if (init.redirect !== 'follow') return (await ask(url, init.redirect)) ?? 'no_answer';
    // Once more after a request that was dropped on the way: it says nothing of the session.
    const unfollowed = async (address: string) =>
      (await ask(address, 'manual')) ?? (await ask(address, 'manual'));
    const page = await unfollowed(url);
    if (page === null) return 'no_answer';
    if (!isRedirect(page)) return page;
    const home = new URL('/', url).href;
    const steam = url === home ? page : await unfollowed(home);
    if (steam === null) return 'no_answer';
    if (isRedirect(steam)) return 'sent_away';
    return (await ask(url, 'follow')) ?? 'no_answer';
  }

  /** A read, whose answer is of use only when Steam says it is one. */
  function whenOk(answer: SteamResult<Answered>): SteamResult<Answered> {
    if (!answer.ok || (answer.value.status >= 200 && answer.value.status < 300)) return answer;
    return { ok: false, failure: endedOrUnexpected(answer.value.status) };
  }

  return {
    community: async (call, path, as = 'signed_in') =>
      whenOk(
        await request(call, `${origins.community}${path}`, {
          method: 'GET',
          credentials: as === 'signed_in' ? 'include' : 'omit',
          // Followed only within Steam (`fetched`): landed anywhere but on this host, the session has ended.
          redirect: 'follow',
          headers: { accept: PAGE_ACCEPT },
        }),
      ),

    api: async (call, path, session, query) => {
      const search = new URLSearchParams({ access_token: session.accessToken.reveal(), ...query });
      return whenOk(
        await request(call, `${origins.api}${path}?${search.toString()}`, {
          method: 'GET',
          credentials: 'omit',
          // The token is in the address: it is never carried on to another one.
          redirect: 'manual',
          headers: { accept: 'application/json' },
        }),
      );
    },

    post: async (call, path, session, fields, page) => {
      const form = { sessionid: session.sessionId.reveal(), ...fields };
      const referer = page === undefined ? null : `${origins.community}${page.from}`;
      const send = () =>
        request(
          call,
          `${origins.community}${path}`,
          {
            method: 'POST',
            credentials: 'include',
            // Steam answers its forms in place; a redirect is its sign-in, and nothing follows it.
            redirect: 'manual',
            headers: {
              accept: 'application/json, text/javascript, */*; q=0.01',
              'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
            },
            body: new URLSearchParams(form).toString(),
          },
          { form, referer },
        );
      if (page === undefined || referer === null) return send();
      const sent = await deps.withReferer(referer, async () =>
        (await page.justBefore()) ? send() : null,
      );
      return sent ?? { ok: false, failure: { kind: 'not_asked' } };
    },
  };
}

function isRedirect({ type, status }: Response): boolean {
  return type === 'opaqueredirect' || (status >= 300 && status < 400);
}

function endedOrUnexpected(status: number): SteamFailure {
  return status === 401 || status === 403
    ? { kind: 'session_ended' }
    : { kind: 'unexpected', status };
}

function serverTimeOf(response: Response): number | null {
  const header = response.headers.get('date');
  const time = header === null ? Number.NaN : Date.parse(header);
  return Number.isFinite(time) ? time : null;
}

function parsed(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/**
 * Whether Steam's Web API did what it was asked. It answers a failure with HTTP 200 and an empty
 * `response` too, as it answers for an offer that is not theirs: only this tells that from an
 * account with no offers.
 */
function saysDone({ eresult }: Answered): boolean {
  return eresult === '1';
}

/** Steam's own page for a new offer to the owner of a trade link. */
function newOfferPath(link: SteamTradeLink): string {
  return `/tradeoffer/new/?partner=${String(link.partnerAccountId)}&token=${link.token}`;
}

export function createSteamWeb(steam: SteamRequests): SteamWeb {
  return {
    async signInPage(path) {
      const answer = await steam.community('sign_in_page', path);
      return answer.ok ? { ok: true, value: readSignInPage(answer.value.body.reveal()) } : answer;
    },

    async sentOffers(session) {
      const answer = await steam.api('sent_offers', '/IEconService/GetTradeOffers/v1/', session, {
        get_sent_offers: 'true',
      });
      if (!answer.ok) return answer;
      const { status, serverTime, body } = answer.value;
      const read = saysDone(answer.value) ? readSentOffers(parsed(body.reveal())) : null;
      return read === null
        ? { ok: false, failure: { kind: 'unexpected', status } }
        : { ok: true, value: { ...read, serverTime } };
    },

    async tradeHistory(session, since) {
      const entries: ObservedTrade[] = [];
      let unreadable = 0;
      let after: { tradeId: string; timeInitSeconds: number } | null = null;
      const sinceSeconds = Math.floor(since.getTime() / 1000);
      for (let pageNumber = 0; pageNumber < MAX_HISTORY_PAGES; pageNumber += 1) {
        const answer: SteamResult<Answered> = await steam.api(
          'trade_history',
          '/IEconService/GetTradeHistory/v1/',
          session,
          {
            max_trades: String(TRADES_PER_PAGE),
            include_failed: 'true',
            get_descriptions: 'false',
            ...(after === null
              ? {}
              : {
                  start_after_time: String(after.timeInitSeconds),
                  start_after_tradeid: after.tradeId,
                }),
          },
        );
        if (!answer.ok) return answer;
        const read = saysDone(answer.value)
          ? readTradeHistory(parsed(answer.value.body.reveal()))
          : null;
        if (read === null) {
          return { ok: false, failure: { kind: 'unexpected', status: answer.value.status } };
        }
        entries.push(...read.entries);
        unreadable += read.unreadable;
        if (!read.more || read.last === null || read.last.timeInitSeconds < sinceSeconds) break;
        after = read.last;
      }
      return { ok: true, value: { entries, unreadable, serverTime: null } };
    },

    async newOfferPage(link) {
      const answer = await steam.community('new_offer_page', newOfferPath(link));
      return answer.ok ? { ok: true, value: readNewOfferPage(answer.value.body.reveal()) } : answer;
    },

    async sendOffer({ session, partnerSteamId, link, assetId, message, justBefore }) {
      const offer = {
        newversion: true,
        version: 2,
        me: {
          assets: [{ appid: 730, contextid: '2', amount: 1, assetid: assetId }],
          currency: [],
          ready: false,
        },
        them: { assets: [], currency: [], ready: false },
      };
      const answer = await steam.post(
        'send_offer',
        '/tradeoffer/new/send',
        session,
        {
          serverid: '1',
          partner: partnerSteamId,
          tradeoffermessage: message,
          json_tradeoffer: JSON.stringify(offer),
          captcha: '',
          trade_offer_create_params: JSON.stringify({ trade_offer_access_token: link.token }),
        },
        // Steam compares the partner of the page an offer comes from with the form's.
        { from: newOfferPath(link), justBefore },
      );
      // Sent on elsewhere, most likely to its sign-in: what became of the offer, no one said.
      if (!answer.ok) {
        const { kind } = answer.failure;
        return kind === 'session_ended' ? { ok: false, failure: { kind: 'sent_away' } } : answer;
      }
      const { status, body } = answer.value;
      const read = readSendAnswer(parsed(body.reveal()));
      if (read?.state === 'sent' && status === 200) return { ok: true, value: read };
      if (status === 401) return { ok: false, failure: { kind: 'session_ended' } };
      const words = read?.state === 'refused' ? read.message : null;
      const ruledOut = rulesOfferOut(status, words);
      // A 403 is Steam's refusal of this offer, not of the session, which was used a moment before.
      return words !== null || ruledOut
        ? { ok: false, failure: { kind: 'refused', status, message: words, ruledOut } }
        : { ok: false, failure: { kind: 'unexpected', status } };
    },

    async cancelOffer(session, tradeOfferId) {
      const answer = await steam.post(
        'cancel_offer',
        `/tradeoffer/${tradeOfferId}/cancel`,
        session,
        {},
      );
      if (!answer.ok) return answer;
      const { status, body } = answer.value;
      if (status === 200) return { ok: true, value: null };
      const json = parsed(body.reveal());
      const message =
        typeof json === 'object' && json !== null
          ? steamWords(Reflect.get(json, 'strError'))
          : null;
      return status === 401 || status === 403
        ? { ok: false, failure: { kind: 'session_ended' } }
        : { ok: false, failure: { kind: 'refused', status, message, ruledOut: false } };
    },
  };
}

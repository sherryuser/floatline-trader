/**
 * Steam refuses a trade offer, or a cancel, sent without the headers of its own pages, and a
 * browser does not let a script set those. So the worker sets them with session rules (gone when
 * the browser closes) that match its own two kinds of request and nothing else: a POST to Steam's
 * send address or to an offer's cancel address, made by this extension itself (`initiatorDomains`:
 * its id) outside any tab (`tabIds`: none, which is where the worker's own requests come from).
 * The seller's browsing, Steam's own pages and every other extension are never matched.
 *
 * The cancel's rule stands from the worker's start: any cancel comes from the sent offers page.
 * The send's does not: Steam compares the partner in the `Referer` with the offer's and answers
 * 403 when it is missing or another's, so its `Referer` is Steam's own new-offer page for that
 * buyer. The rule is made for one send and taken away when Steam has answered. One rule holds one
 * buyer's page, so sends go one at a time: the queue is `trading.ts`'s, whose turn covers the last
 * checks and the record too.
 */

/** The rules' ids, fixed so that a new one replaces the old rather than adding more. */
export const REFERER_RULE_IDS = { send: 7_301, cancel: 7_302 } as const;

/** `chrome.tabs.TAB_ID_NONE`: a request made outside any tab, as the service worker's are. */
const NO_TAB = -1;

function escapeForRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

interface HeaderSet {
  readonly header: 'referer' | 'origin';
  readonly operation: 'set';
  readonly value: string;
}

export interface RefererRule {
  readonly id: number;
  readonly priority: 1;
  readonly action: {
    readonly type: 'modifyHeaders';
    readonly requestHeaders: readonly HeaderSet[];
  };
  readonly condition: {
    readonly regexFilter: string;
    readonly requestMethods: readonly ['post'];
    readonly resourceTypes: readonly ['xmlhttprequest'];
    readonly initiatorDomains: readonly [string];
    readonly tabIds: readonly [number];
  };
}

function rule(
  id: number,
  regexFilter: string,
  requestHeaders: readonly HeaderSet[],
  extensionId: string,
): RefererRule {
  return {
    id,
    priority: 1,
    action: { type: 'modifyHeaders', requestHeaders },
    condition: {
      regexFilter,
      requestMethods: ['post'],
      resourceTypes: ['xmlhttprequest'],
      initiatorDomains: [extensionId],
      tabIds: [NO_TAB],
    },
  };
}

/** For one send: `referer` is Steam's new-offer page for its buyer. */
export function sendRule(
  communityOrigin: string,
  extensionId: string,
  referer: string,
): RefererRule {
  return rule(
    REFERER_RULE_IDS.send,
    `^${escapeForRegex(communityOrigin)}/tradeoffer/new/send$`,
    [{ header: 'referer', operation: 'set', value: referer }],
    extensionId,
  );
}

/** For every cancel: Steam answers 403 to one without its own `Origin` too. */
export function cancelRule(communityOrigin: string, extensionId: string): RefererRule {
  return rule(
    REFERER_RULE_IDS.cancel,
    `^${escapeForRegex(communityOrigin)}/tradeoffer/[0-9]{1,20}/cancel$`,
    [
      { header: 'referer', operation: 'set', value: `${communityOrigin}/my/tradeoffers/sent/` },
      { header: 'origin', operation: 'set', value: communityOrigin },
    ],
    extensionId,
  );
}

/**
 * Makes one request with its `Referer` set, and leaves nothing of it behind. Null, and no request
 * made, when the browser did not take the rule: without it Steam refuses the offer, and with an
 * older one it would come from another buyer's page.
 */
export type WithReferer = <T>(referer: string, send: () => Promise<T>) => Promise<T | null>;

/** `set` says whether the browser took the rule. */
export function refererFor(rules: {
  readonly set: (referer: string) => Promise<boolean>;
  readonly clear: () => Promise<unknown>;
}): WithReferer {
  let busy = false;
  return async (referer, send) => {
    if (busy) throw new Error('Two offers were sent at once');
    busy = true;
    try {
      return (await rules.set(referer)) ? await send() : null;
    } finally {
      await rules.clear();
      busy = false;
    }
  };
}

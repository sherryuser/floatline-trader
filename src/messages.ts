/**
 * What the popup, the welcome page and the scripts on Steam's pages ask the background worker,
 * which alone holds the token and talks to Floatline's API. Every request is checked against
 * these shapes before the worker acts on it.
 */
import { z } from 'zod';
import { extensionPairingCodeSchema, reportOfferBodySchema } from './contract.ts';
import type {
  ExtensionFollowStep,
  ExtensionInventoryResponse,
  ExtensionPopupResponse,
  ExtensionSaleToSend,
  OfferConfirmation,
  SellerSale,
} from './contract.ts';

export const settingsSchema = z.object({
  notifyItemSold: z.boolean(),
  // The two that came later: a browser that kept the others' choices keeps them.
  notifyToConfirm: z.boolean().default(true),
  notifyBuyerAccepted: z.boolean(),
  notifyPaid: z.boolean().default(true),
  inventoryOverlay: z.boolean(),
});
export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  notifyItemSold: true,
  notifyToConfirm: true,
  notifyBuyerAccepted: true,
  notifyPaid: true,
  inventoryOverlay: true,
};

const uuid = z.uuid();
const steamNumber = z.string().regex(/^[1-9][0-9]{0,19}$/);

export const requestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('popup') }),
  z.object({
    kind: z.literal('pair'),
    code: extensionPairingCodeSchema,
    /** True only when the seller, in the extension, agreed to replace the current connection. */
    replace: z.boolean(),
  }),
  z.object({ kind: z.literal('disconnect') }),
  z.object({ kind: z.literal('settings'), settings: settingsSchema }),
  /** Pauses the sending for an hour from now, or ends the pause. */
  z.object({ kind: z.literal('pause'), on: z.boolean() }),
  z.object({ kind: z.literal('alert_seen'), orderId: uuid }),
  z.object({ kind: z.literal('open_sale'), orderId: uuid }),
  /** The seller, asked in the popup, saw no offer for the sale among their sent ones: `open_sale` again. */
  z.object({ kind: z.literal('none_there'), orderId: uuid }),
  z.object({ kind: z.literal('trade_page_sale'), pageUrl: z.url() }),
  /**
   * The seller pressed send on Steam's own page: may it go? If so the attempt is written down, as the
   * worker's own are, and `by_hand_end` says what came of it. Without that word its end is not known.
   */
  z.object({ kind: z.literal('by_hand_start'), orderId: uuid }),
  z.object({
    kind: z.literal('by_hand_end'),
    orderId: uuid,
    startedAt: z.iso.datetime({ offset: true }),
    end: z.discriminatedUnion('state', [
      z.object({ state: z.literal('sent'), tradeOfferId: steamNumber }),
      /** Steam's answer rules out that it made an offer, or it was never asked. */
      z.object({ state: z.literal('none_made') }),
      z.object({ state: z.literal('unknown') }),
    ]),
  }),
  z.object({ kind: z.literal('report_offer'), orderId: uuid, body: reportOfferBodySchema }),
  z.object({ kind: z.literal('sent_offers_page') }),
  z.object({ kind: z.literal('report_cancelled'), orderId: uuid, tradeOfferId: steamNumber }),
  z.object({ kind: z.literal('inventory_overlay') }),
  /** The seller made the panel on their Steam inventory its header alone, or whole again. */
  z.object({ kind: z.literal('helper_small'), small: z.boolean() }),
  /** A tab shows Steam's API key page, with the warning on it or without: the toolbar's button says so there. */
  z.object({ kind: z.literal('key_page'), warns: z.boolean() }),
  /** Follow the seller's sales on Steam now (the popup asks when it opens). */
  z.object({ kind: z.literal('follow') }),
  /** The seller's Send, which a sale tried before waits for: the worker sends its offer to Steam. */
  z.object({ kind: z.literal('send_offer'), orderId: uuid }),
  /** The site: may the seller make this sale's offer by hand, or may one be out already? */
  z.object({ kind: z.literal('by_hand_allowed'), orderId: uuid }),
  /** The seller's Cancel: the worker cancels the offer the sale says to cancel. */
  z.object({ kind: z.literal('cancel_offer'), orderId: uuid }),
  /** Steam's own page in a tab, where Steam renews an ended session or signs the seller in. */
  z.object({ kind: z.literal('open_steam') }),
]);
export type Request = z.infer<typeof requestSchema>;
export type ByHandEnd = Extract<Request, { kind: 'by_hand_end' }>['end'];

/** A failure as the extension's pages show it: plain words, and whether trying again may help. */
export interface Problem {
  readonly message: string;
  readonly retry: boolean;
}

export type PopupState =
  | {
      readonly paired: false;
      readonly settings: Settings;
      readonly siteOrigin: string;
      /** A disconnect Floatline did not confirm: that token may still be live on its side. */
      readonly disconnectUnconfirmed: boolean;
    }
  | {
      readonly paired: true;
      readonly settings: Settings;
      readonly siteOrigin: string;
      readonly popup: ExtensionPopupResponse | null;
      readonly problem: Problem | null;
      /** The newest sale to send the seller has not seen in the popup yet: the sale alert. */
      readonly alert: SellerSale | null;
      /** Whether Steam is signed in as the seller, compared as this was asked. */
      readonly steam: SteamAccountState;
      /** What the last follow found for each followed sale, by order id. */
      readonly follow: Readonly<Record<string, FollowView>>;
      /** The sales whose last try only the seller can settle, by looking at their sent offers. */
      readonly askSeller: readonly string[];
      /** The sales whose earlier try left no offer: the worker sends them again only on a press. */
      readonly tried: readonly string[];
      /** Of those, by order id, the ones whose try may have made an offer all the same. */
      readonly maybeOut: readonly string[];
      /** The sales whose offer this browser made, after its own checks. */
      readonly sentHere: readonly string[];
      /** Whether a page of Steam's is open behind the seller's now, to renew a session that ended. */
      readonly renewing: boolean;
      /** This browser, as Floatline names it to the seller: "Chrome on macOS". */
      readonly browser: string;
      /** Until when the seller paused the sending; null when they did not, or it is over. */
      readonly pausedUntil: string | null;
      /** The sales whose offer waits for that, by order id. */
      readonly waiting: readonly string[];
    };

/**
 * What the worker writes in the browser's storage as something changed, which an open page of the extension draws itself
 * anew for: the connection (in local storage), and what was found of the seller's sales and of Steam (in the session's).
 */
export const CHANGED_KEYS = {
  connection: 'connectionChangedAt',
  follow: 'followView',
  steam: 'steamAccount',
  renewal: 'steamSight',
  pause: 'pausedUntil',
} as const;

/** Whether Steam is signed in, in this browser, as the account Floatline knows the seller by. */
export type SteamAccountState =
  /** Not compared yet. */
  | 'not_checked'
  | 'found'
  | 'signed_out'
  | 'other_account'
  /** The session has ended, and only Steam's own page in a tab renews it. */
  | 'ended'
  /** Steam answers, and nothing this version knows to look at gives it a session it can use. */
  | 'unreadable'
  | 'unavailable';

/** Where the seller can go when the extension could not do it: Steam's own pages. */
export type Fallback = 'trade_offer_page' | 'sent_offers' | null;

/** What the last follow found for one sale, as the popup draws it. */
export interface FollowView {
  readonly step: ExtensionFollowStep;
  /** Steam's state of the sale's offer, when one was seen. */
  readonly offerState: number | null;
  /** Steam's status of the sale's trade, when one was seen (12: undone). */
  readonly tradeStatus: number | null;
  /** Why the last send or cancel did not happen, and where to go instead. */
  readonly problem: Problem | null;
  readonly fallback: Fallback;
  readonly reference: string;
  /** Open offers an ended sale left at Steam (a sale at `watch`), to cancel. */
  readonly leftover: readonly string[];
  /** Of those, the ones asking for items back: the seller's own trades, only cancelled on a click. */
  readonly leftoverAsking: readonly string[];
  /** The item whose offer the worker canceled by itself, once the sale had ended; null otherwise. */
  readonly canceledItem: string | null;
}

/** Why the worker did not send an offer (what the site is told, too). */
export type SendFailure =
  | 'not_paired'
  | 'busy'
  | 'not_to_send'
  | 'floatline_failed'
  | 'not_a_trade_link'
  | 'steam_signed_out'
  | 'steam_other_account'
  | 'steam_ended'
  | 'steam_unreadable'
  | 'steam_unavailable'
  /** The browser did not take the header an offer needs: Steam was not asked. */
  | 'not_asked'
  | 'other_offer_open'
  | 'already_sent'
  | 'wait'
  | 'needs_click'
  /** The seller paused the sending while the worker was at it: nothing was asked of Steam. */
  | 'paused'
  | 'steam_would_hold'
  | 'checks_failed'
  | 'steam_refused'
  | 'steam_unknown';

export type SendOutcome =
  | {
      readonly state: 'sent';
      readonly tradeOfferId: string;
      readonly confirmation: OfferConfirmation;
      /** True when an open offer for the sale was there already and was reported instead. */
      readonly already: boolean;
      readonly report: ReportOutcome;
    }
  | {
      readonly state: 'not_sent';
      readonly reason: SendFailure;
      readonly problem: Problem;
      readonly fallback: Fallback;
    };

/** Whether a send from Steam's own page may go. `startedAt` names the attempt written down. */
export type ByHandStart =
  | { readonly state: 'go'; readonly startedAt: string }
  | {
      readonly state: 'not_now';
      readonly problem: Problem;
      /** `sent_offers`: an offer for the sale may be out already, and Steam's sent offers say. */
      readonly fallback: Fallback;
      /** The worker is at this sale's offer now, and that alone is why not: worth asking again. */
      readonly atWork: boolean;
    };

export type CancelOutcome =
  | { readonly state: 'cancelled'; readonly report: ReportOutcome }
  /** Offers an ended sale left open are cancelled; the follow tells Floatline. */
  | { readonly state: 'cleared' }
  /** The offer had ended already (declined, expired, cancelled): the follow reports it. */
  | { readonly state: 'over' }
  | {
      readonly state: 'not_cancelled';
      readonly reason:
        | 'not_paired'
        | 'busy'
        | 'not_to_cancel'
        | 'floatline_failed'
        | 'steam_signed_out'
        | 'steam_other_account'
        | 'steam_ended'
        | 'steam_unreadable'
        | 'steam_unavailable'
        | 'not_found'
        | 'steam_refused';
      readonly problem: Problem;
      readonly fallback: Fallback;
    };

/** Why pairing failed, in the API's own words (what the site is told, too). */
export type PairFailure =
  | 'pairing_code_not_valid'
  /** Steam in this browser is another account than the seller's, or no one's: nothing changed. */
  | 'steam_account_mismatch'
  | 'steam_signed_out'
  | 'too_many_pairing_attempts'
  /** Floatline took too long to answer: nothing changed, and the same code may be tried again. */
  | 'pairing_busy'
  /** A token is held already: nothing changed. Only the seller, in the extension, replaces it. */
  | 'already_connected'
  | 'failed';

export type PairOutcome =
  | { readonly paired: true; readonly tokenId: string }
  | {
      readonly paired: false;
      readonly reason: PairFailure;
      readonly problem: Problem;
      /** With `already_connected`: the Steam name the extension is connected to, if known. */
      readonly connectedTo?: string | null;
    };

export type ReportOutcome =
  | { readonly state: 'reported' | 'replayed' }
  | { readonly state: 'refused'; readonly problem: Problem }
  /** Floatline could not be reached: the report is kept and sent again until it is answered. */
  | { readonly state: 'queued' };

export interface CancelTarget {
  readonly orderId: string;
  readonly tradeOfferId: string;
  readonly reference: string;
  readonly itemName: string;
}

export interface SentOffersPageState {
  readonly cancel: readonly CancelTarget[];
  /** Offers reported as needing the Steam app's confirmation. */
  readonly awaitingConfirmation: readonly {
    readonly tradeOfferId: string;
    readonly reference: string;
  }[];
}

export type InventoryOverlayState =
  | { readonly state: 'off' }
  | { readonly state: 'not_paired' }
  | { readonly state: 'problem'; readonly problem: Problem }
  | {
      readonly state: 'answered';
      readonly inventory: ExtensionInventoryResponse;
      readonly siteOrigin: string;
      /** Whether the panel for the clicked copy is its header alone, as the seller left it. */
      readonly small: boolean;
    };

export interface SaleOpened {
  readonly opened: boolean;
  readonly problem: Problem | null;
  readonly fallback: Fallback;
}

/** What each request is answered with. */
export interface Responses {
  popup: PopupState;
  pair: PairOutcome;
  /** `confirmed` false: Floatline could not be told, so the token may still be live there. */
  disconnect: { readonly confirmed: boolean };
  settings: { readonly done: true };
  pause: { readonly done: true };
  alert_seen: { readonly done: true };
  /** `fallback`: an offer for the sale may be out already, and Steam's sent offers say. */
  open_sale: SaleOpened;
  none_there: SaleOpened;
  /** `notNow`: the page is for this sale, whose offer is not to be made by hand now, and why. */
  trade_page_sale: {
    readonly sale: ExtensionSaleToSend | null;
    /** Why nothing may be sent from the page; with no sale, why Floatline could not say whether there is one. */
    readonly notNow: Problem | null;
    /** The worker is at this sale's offer now, and that alone is why not: worth asking again. */
    readonly atWork: boolean;
  };
  by_hand_start: ByHandStart;
  by_hand_end: { readonly done: true };
  report_offer: ReportOutcome;
  sent_offers_page: SentOffersPageState;
  report_cancelled: ReportOutcome;
  inventory_overlay: InventoryOverlayState;
  helper_small: { readonly done: true };
  key_page: { readonly done: true };
  follow: { readonly done: true };
  send_offer: SendOutcome;
  by_hand_allowed: { readonly allowed: boolean };
  cancel_offer: CancelOutcome;
  open_steam: { readonly done: true };
}

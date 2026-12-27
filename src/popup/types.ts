/** What the popup is drawn from beyond the worker's state, and what its presses do. */
import type { Fallback, PopupState, Settings } from '../messages.ts';

export type Paired = Extract<PopupState, { paired: true }>;

/** The seller's sales with what needs them; the settings; or one sale, step by step, by its order id. */
export type View = 'overview' | 'settings' | { readonly sale: string };

/** A typed code waiting for the seller's word before it replaces the current connection. */
export interface ReplaceQuestion {
  readonly connectedTo: string | null;
}

/** What the popup says after the seller's own action, and where they can go instead. */
export interface Notice {
  readonly tone: 'problem' | 'done';
  readonly message: string;
  /** Steam's own page for this sale, when the extension could not do it itself. */
  readonly fallback: { readonly orderId: string; readonly to: Exclude<Fallback, null> } | null;
}

/** What the popup draws beyond the worker's state: its own notes and what is under way. */
export interface PopupExtras {
  readonly pairProblem?: string | null;
  readonly notice?: Notice | null;
  readonly prompt?: ReplaceQuestion | null;
  /** Sales whose Send or Cancel is under way. */
  readonly busy?: ReadonlySet<string>;
  /** When the worker answered with this state; now, where it is not said. */
  readonly checkedAt?: Date;
  /** What a development build adds, in the settings and under the pairing form. */
  readonly development?: HTMLElement | null;
}

export interface PopupActions {
  /** Send: what a sale tried before waits for. The worker sends the others by itself. */
  readonly sendSale: (orderId: string) => void;
  /** Steam's own trade offer page for the sale, prepared, when the worker could not send. */
  readonly openSale: (orderId: string) => void;
  /** The seller looked and saw no offer for the sale among their sent ones: on to Steam's page. */
  readonly noneThere: (orderId: string) => void;
  /** Cancel: the worker cancels the offer the sale says to cancel. */
  readonly cancelSale: (orderId: string) => void;
  readonly openSite: () => void;
  /** The site's list of the seller's sales and payouts. */
  readonly openHistory: () => void;
  /** Account's Trading setup, on the site. */
  readonly openTradingSetup: () => void;
  readonly openSentOffers: () => void;
  readonly showView: (view: View) => void;
  /** Asks the worker for its state again. */
  readonly refresh: () => void;
  readonly pair: (code: string) => void;
  /** The seller agreed to replace the current connection with the code they typed. */
  readonly replace: () => void;
  readonly keep: () => void;
  readonly disconnect: () => void;
  /** Pauses the sending for an hour, or ends the pause. */
  readonly pause: (on: boolean) => void;
  readonly saveSettings: (settings: Settings) => void;
  /** Steam's own page, where an ended session is renewed. */
  readonly openSteam: () => void;
}

/** What every part of the popup is drawn with. */
export interface Drawing {
  readonly actions: PopupActions;
  readonly now: Date;
  readonly checkedAt: Date;
  readonly busy: ReadonlySet<string>;
}

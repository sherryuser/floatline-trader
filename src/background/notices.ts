/**
 * What the browser tells the seller, as they read it, and where a press on it leads. Each id carries the sale's reference
 * after its kind: a worker started anew by the press knows of nothing else. A deadline is a time of the day and never
 * "in 11 hours", for a notice may be read long after it came.
 */
import { saleReferenceSchema } from '../contract.ts';
import type {
  ExtensionSaleToFollow,
  OfferConfirmation,
  SellerSale,
  SteamSight,
} from '../contract.ts';
import { SALE_ENDED } from '../sale/send-answer.ts';
import { formatDateTime, formatDay, formatMoney, formatTime } from '../ui/format.ts';

export interface BrowserNotice {
  readonly id: string;
  readonly title: string;
  readonly message: string;
  /** The one button under it, which does what a press on the notice does; null for none. */
  readonly button: string | null;
}

const VIEW_SALE = 'View sale';

/** `held`: why its offer does not go out now; null when it does. */
export function soldNotice(
  sale: SellerSale,
  held: { readonly pausedUntil: string } | 'trouble' | null,
): BrowserNotice {
  const now =
    held === null
      ? 'Sending the offer now.'
      : held === 'trouble'
        ? 'The offer waits: open the extension to see why.'
        : `Sending is paused until ${formatTime(new Date(held.pausedUntil))}.`;
  return {
    id: `sold:${sale.reference}`,
    title: `Sold: ${sale.item.name}`,
    message: `${now} You get ${formatMoney(sale.payout)}.`,
    button: VIEW_SALE,
  };
}

/** Until it is confirmed, the time to send still runs. */
export function confirmNotice(
  { reference, copy, sendBy }: ExtensionSaleToFollow,
  tradeOfferId: string,
  confirmation: Exclude<OfferConfirmation, 'none'>,
): BrowserNotice {
  const by = sendBy === null ? '' : ` Confirm by ${formatDateTime(new Date(sendBy))}.`;
  return {
    id: `confirm:${reference}`,
    title:
      confirmation === 'mobile'
        ? 'Confirm the offer in the Steam app'
        : 'Confirm the offer from Steam’s email',
    message: `Offer #${tradeOfferId} for ${copy.marketHashName}.${by}`,
    button: VIEW_SALE,
  };
}

export function acceptedNotice(sale: SellerSale): BrowserNotice {
  const from =
    sale.state.state === 'in_protection' || sale.state.state === 'delivered'
      ? ` pays from ${formatDay(new Date(sale.state.earliestAt))}`
      : ' is yours';
  return {
    id: `accepted:${sale.reference}`,
    title: 'Buyer accepted',
    message: `${sale.item.name}. ${formatMoney(sale.payout)}${from}.`,
    button: VIEW_SALE,
  };
}

export function paidNotice(sale: SellerSale): BrowserNotice {
  return {
    id: `paid:${sale.reference}`,
    title: `Paid: +${formatMoney(sale.payout)}`,
    message:
      sale.followedOnSteam === true
        ? `Steam’s protection ended for ${sale.item.name}. The money is in your balance.`
        : `${sale.item.name}. The money is in your balance.`,
    button: VIEW_SALE,
  };
}

/** In place of a reference, where a press leads to Steam, or to the seller's listings on Floatline. */
const STEAM = 'steam';
const LISTINGS = 'listings';

export function hiddenNotice(
  state: Exclude<SteamSight['state'], 'not_needed' | 'read'>,
  listings: number,
): BrowserNotice {
  const why: Readonly<Record<typeof state, string>> = {
    waiting: 'We lost your Steam session.',
    ended: 'We lost your Steam session.',
    refused: 'Steam does not accept your sign-in right now.',
    other_account: 'Steam in this browser is signed in to another account.',
  };
  const one = listings === 1;
  return {
    id: `hidden:${state === 'refused' ? LISTINGS : STEAM}`,
    title: one ? 'Your listing is hidden' : 'Your listings are hidden',
    message: `${why[state]} ${one ? '1 listing is' : `${String(listings)} listings are`} hidden until we reconnect.`,
    // Steam's own page mends nothing where Steam refuses the sign-in it has.
    button: state === 'refused' ? 'My listings' : 'Open Steam',
  };
}

export function notSentNotice(reference: string, why: string): BrowserNotice {
  return {
    id: `not-sent:${reference}`,
    title: 'Offer not sent',
    message: `${reference}: ${why}`,
    button: VIEW_SALE,
  };
}

export function canceledNotice(
  reference: string,
  tradeOfferId: string,
  item: string,
): BrowserNotice {
  return {
    id: `canceled:${reference}:${tradeOfferId}`,
    title: 'Offer canceled',
    message: `${item}. ${SALE_ENDED}`,
    button: null,
  };
}

/** Where a press on the notice with this id leads. */
export function pressOf(
  id: string,
):
  | { readonly to: 'sale'; readonly reference: string }
  | { readonly to: 'steam' | 'listings' }
  | null {
  const [, about = ''] = id.split(':');
  if (about === STEAM) return { to: 'steam' };
  if (about === LISTINGS) return { to: 'listings' };
  return saleReferenceSchema.safeParse(about).success ? { to: 'sale', reference: about } : null;
}

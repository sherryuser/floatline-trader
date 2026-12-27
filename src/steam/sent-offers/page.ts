/**
 * Reading Steam's sent offers page (`/tradeoffers/sent/`). Each offer is a block
 * `div.tradeoffer#tradeofferid_<id>`; one Steam has not sent yet, because the Steam app must
 * confirm it, carries a banner reading "Awaiting Mobile Confirmation"; one that can still be
 * cancelled has Steam's own `CancelTradeOffer` link in its footer.
 */

export interface SentOffer {
  readonly tradeOfferId: string;
  readonly element: HTMLElement;
  /** Steam's banner says the Steam app must still confirm it (read in English only). */
  readonly awaitingMobileConfirmation: boolean;
  readonly cancellable: boolean;
  /** Steam's own cancel link of this offer, if it has one. */
  readonly cancelLink: Element | null;
}

const OFFER_ID = /^tradeofferid_([1-9][0-9]{0,19})$/;

export function readSentOffers(document: Document): readonly SentOffer[] {
  return [...document.querySelectorAll<HTMLElement>('div.tradeoffer[id^="tradeofferid_"]')].flatMap(
    (element) => {
      const id = OFFER_ID.exec(element.id)?.[1];
      if (id === undefined) return [];
      const banner = element.querySelector('.tradeoffer_items_banner')?.textContent ?? '';
      const cancelLink =
        [...element.querySelectorAll('.tradeoffer_footer_actions a')].find((link) =>
          (link.getAttribute('href') ?? '').includes('CancelTradeOffer'),
        ) ?? null;
      return [
        {
          tradeOfferId: id,
          element,
          awaitingMobileConfirmation: /Awaiting Mobile Confirmation/i.test(banner),
          cancellable: cancelLink !== null,
          cancelLink,
        },
      ];
    },
  );
}

import { describe, expect, it } from 'vitest';
import { createStubWorld, STUB_ASSETS } from '../src/api/stub.ts';
import type { ExtensionInventoryCopy, SaleFollowed, SellerSale } from '../src/contract.ts';
import { DEVELOPMENT_EXTENSION_ID } from '../src/manifest.ts';
import type { FollowView, PopupState } from '../src/messages.ts';
import { DEFAULT_SETTINGS } from '../src/messages.ts';
import { renderPopup } from '../src/popup/view.ts';
import type { PopupActions, View } from '../src/popup/view.ts';
import { renderWelcome } from '../src/welcome/view.ts';
import type { WelcomeActions } from '../src/welcome/view.ts';
import {
  renderInventoryBar,
  renderSidePanel,
  renderTileDecoration,
} from '../src/steam/inventory/overlay-view.ts';
import { renderTradePanel } from '../src/steam/trade-offer/panel-view.ts';
import { formatTime } from '../src/ui/format.ts';

const NOW = new Date('2026-11-20T12:00:00Z');
const SITE = 'https://floatline.test';
const world = createStubWorld(NOW, DEVELOPMENT_EXTENSION_ID);

const noActions: PopupActions = {
  sendSale: () => undefined,
  openSale: () => undefined,
  noneThere: () => undefined,
  cancelSale: () => undefined,
  openSteam: () => undefined,
  openSite: () => undefined,
  openHistory: () => undefined,
  openTradingSetup: () => undefined,
  refresh: () => undefined,
  openSentOffers: () => undefined,
  showView: () => undefined,
  pair: () => undefined,
  replace: () => undefined,
  keep: () => undefined,
  disconnect: () => undefined,
  saveSettings: () => undefined,
  pause: () => undefined,
};

type Paired = Extract<PopupState, { paired: true }>;

const pairedState: Paired = {
  paired: true,
  settings: DEFAULT_SETTINGS,
  siteOrigin: SITE,
  popup: world.popup,
  problem: null,
  alert: world.popup.sales[0] ?? null,
  steam: 'found',
  follow: {},
  askSeller: [],
  tried: [],
  maybeOut: [],
  sentHere: [],
  renewing: false,
  browser: 'Chrome on macOS',
  pausedUntil: null,
  waiting: [],
};

const notLinked: PopupState = {
  ...{ paired: false, settings: DEFAULT_SETTINGS, siteOrigin: SITE },
  disconnectUnconfirmed: false,
};

function text(element: HTMLElement): string {
  return element.textContent.replace(/\s+/g, ' ');
}

function copyOf(assetId: string): ExtensionInventoryCopy {
  if (world.inventory.state !== 'read') throw new Error('fixture');
  const copy = world.inventory.copies.find((item) => item.assetId === assetId);
  if (copy === undefined) throw new Error('fixture');
  return copy;
}

describe('what a seller agrees to by connecting', () => {
  it('stands beside the field for a code, in the popup and on the welcome page, with the privacy page', () => {
    const welcome = {
      ...{ pair: noActions.pair, replace: noActions.replace },
      keep: noActions.keep,
    };
    for (const page of [
      renderPopup(notLinked, 'overview', noActions, NOW),
      renderWelcome(notLinked, { ...welcome, finish: noActions.openSite }, null),
    ]) {
      expect(text(page)).toContain('By connecting you agree. Privacy');
      expect(text(page)).toContain('gives Floatline a Steam token that ends within a day');
      expect(page.querySelector('[data-testid="agreement"] a')?.getAttribute('href')).toBe(
        `${SITE}/privacy`,
      );
    }
    // Connected, it was agreed to.
    expect(renderPopup(pairedState, 'settings', noActions, NOW).textContent).not.toContain(
      'you agree',
    );
  });
});

describe('the popup', () => {
  type Steam = Paired['steam'];
  const draw = (change: Partial<Paired> = {}, view: View = 'overview', actions = noActions) =>
    renderPopup({ ...pairedState, ...change }, view, actions, NOW);
  const statusOf = (popup: HTMLElement) => popup.querySelector('.popup-status')?.textContent;
  const rowOf = (popup: HTMLElement, sale: SellerSale) => {
    const row = popup.querySelector<HTMLElement>(`[data-order="${sale.orderId}"]`);
    return row === null ? '' : text(row);
  };
  const seen = (change: Partial<FollowView>): FollowView => ({
    ...{ step: 'watch', offerState: null, tradeStatus: null, problem: null, fallback: null },
    ...{ reference: 'FL-ZZ2349', leftover: [], leftoverAsking: [], canceledItem: null },
    ...change,
  });
  const [toSend, sent, cancel, protection] = world.popup.sales;
  if (
    toSend === undefined ||
    sent === undefined ||
    cancel === undefined ||
    protection === undefined
  ) {
    throw new Error('fixture');
  }

  it('shows the balance, how things stand, and each open sale by where it is', () => {
    const popup = draw();
    expect(statusOf(popup)).toBe('Active');
    expect(text(popup)).toContain('$249.17');
    expect(text(popup)).toContain('Same Steam account as Floatline');
    expect(text(popup)).toContain('Live · 6');
    expect(text(popup)).toContain('Trades in progress · 4');
    // The offer goes out by itself, and so does the cancel: nobody is called to act for them.
    expect(rowOf(popup, toSend)).toBe(
      'Bayonet | Tiger ToothSold $482.95 · FL-7K2M9QSending11:42 left',
    );
    expect(rowOf(popup, sent)).toContain('Sent 23 min agoConfirm in app11:36 left');
    expect(rowOf(popup, cancel)).toContain('Not accepted in time.');
    expect(rowOf(popup, protection)).toContain('You get $116.41ProtectedPays from 26 Nov');
    expect(text(popup)).not.toMatch(/Action needed|Cancel the offer\.|did not go out/);
    expect(text(popup)).not.toMatch(/escrow|paid when it ends|confirm delivery|prove/i);
  });

  it('names the one thing that needs the seller, and opens its sale', () => {
    const shown: View[] = [];
    const popup = draw({}, 'overview', { ...noActions, showView: (view) => shown.push(view) });
    const need = popup.querySelector<HTMLButtonElement>('[data-testid="need"]');
    expect(need === null ? '' : text(need)).toContain(
      'Confirm 1 offer in the Steam appAK-47 | Wild Lotus · within 11:36',
    );
    need?.click();
    expect(shown).toEqual([{ sale: sent.orderId }]);
    // Confirmed, by what this browser saw since: it is the buyer's turn.
    const confirmed = draw({
      follow: { [sent.orderId]: seen({ step: 'wait_for_buyer', offerState: 2 }) },
    });
    expect(confirmed.querySelector('[data-testid="need"]')).toBeNull();
    expect(rowOf(confirmed, sent)).toContain('With the buyer');
  });

  it('shows a sale step by step, with what the seller gets, and no buyer’s name', () => {
    const popup = draw({}, { sale: toSend.orderId });
    const words = text(popup);
    expect(statusOf(popup)).toBe('Sending');
    expect(words).toContain('Sold · FL-7K2M9QBayonet | Tiger ToothFactory New · 0.0310');
    expect(words).toContain('You get, after the 2.5% fee$470.88');
    expect(words).toContain(
      'Goes out by itself within a minute. Then confirm it in the Steam app.',
    );
    expect(words).toContain('Send within 11:42:00');
    // The worker sends it by itself: the button is for who will not wait.
    expect(popup.querySelector('[data-testid="sale-send"]')?.textContent).toBe('Send now');

    const out = text(draw({ sentHere: [sent.orderId] }, { sale: sent.orderId }));
    expect(out).toContain('Buyer checked. No trade hold.');
    expect(out).toContain('Offer #7300000001 · tagged FL-3HX8PN');
    expect(out).toContain('Confirm it in the Steam app');
    expect(out).toContain('Confirm within 11:36:00');
    // An offer made without the extension: nothing of it was checked, and nothing is said of a check.
    expect(text(draw({}, { sale: sent.orderId }))).not.toContain('Buyer checked');
  });

  it('says when a sale is paid by how it is followed', () => {
    const paid = (followedOnSteam: boolean) => {
      const sales = [{ ...protection, followedOnSteam }];
      return text(draw({ popup: { ...world.popup, sales } }, { sale: protection.orderId }));
    };
    expect(paid(true)).toContain('In Steam’s trade protection. You’re paid after it.');
    expect(paid(false)).toContain('You’re paid once it is tradable at the buyer');
  });

  it('promises no offer by itself while something stops it, no rate it was not told, and no money for a sale that ended', () => {
    const sale: View = { sale: toSend.orderId };
    expect(text(draw({ steam: 'signed_out' }, sale))).not.toContain('by itself');
    const unsaid = { ...toSend, feeBasisPoints: undefined };
    const words = text(draw({ popup: { ...world.popup, sales: [unsaid] } }, sale));
    expect(words).toContain('after the fee');
    expect(words).not.toContain('%');
    const ended = text(draw({}, { sale: cancel.orderId }));
    expect(ended).toContain('Not sold · FL-Q5WD2R');
    expect(ended).not.toContain('You get');
  });

  it('offers no choice of how offers are sent, and says what is always so', () => {
    const settings = draw({}, 'settings');
    const words = text(settings);
    expect(words).not.toMatch(/Automatic|One click/i);
    expect(words).toContain('We never see your Steam password.');
    expect(words).toContain('This browser · Chrome on macOS');
    const switches = [...settings.querySelectorAll('[role="switch"]')];
    expect(switches.map((one) => one.getAttribute('aria-label'))).toEqual([
      'A skin sold',
      'Offer to confirm in the Steam app',
      'Buyer accepted',
      'Paid to your balance',
      'Float and price on my inventory',
    ]);
    expect(draw().querySelectorAll('[role="radio"], [role="switch"]')).toHaveLength(0);
  });

  it('says that the seller paused the sending and until when, with the way out of it, and which sale does not wait', () => {
    const pressed: boolean[] = [];
    const actions = { ...noActions, pause: (on: boolean) => pressed.push(on) };
    const pausedUntil = new Date(NOW.getTime() + 3_600_000).toISOString();
    const until = formatTime(new Date(pausedUntil));
    const press = (popup: HTMLElement, testId: string) => {
      popup.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.click();
    };
    press(draw({}, 'settings', actions), 'pause');
    const paused = { pausedUntil, waiting: [toSend.orderId] };
    const popup = draw(paused, 'overview', actions);
    expect(statusOf(popup)).toBe('Paused');
    expect(text(popup)).toContain(`You paused sending until ${until}.`);
    expect(rowOf(popup, toSend)).toContain('Paused');
    expect(rowOf(popup, sent)).toContain('Confirm in app');
    press(popup, 'resume');
    press(draw(paused, 'settings', actions), 'pause');
    expect(pressed).toEqual([true, false, false]);
    const one = draw(paused, { sale: toSend.orderId });
    expect(statusOf(one)).toBe('Paused');
    expect(text(one)).toContain(`You paused sending until ${until}.`);
    // One whose time to send would run out does not wait, and goes all the same.
    expect(rowOf(draw({ pausedUntil }), toSend)).toContain('Sending');
  });

  it('says the worst thing that stands in the way of the sales, with one way out of it', () => {
    let opened = 0;
    const actions = {
      ...noActions,
      openSteam: () => {
        opened += 1;
      },
    };
    const words: Readonly<Partial<Record<Steam, string>>> = {
      other_account:
        'Steam is signed in to another accountFloatline is linked to Player One, but Steam in this browser uses another account.',
      signed_out: 'Steam is signed out in this browserSign in as Player One.',
      ended: 'Your Steam session ended',
    };
    for (const steam of ['other_account', 'signed_out', 'ended'] as const) {
      const popup = draw({ steam }, 'overview', actions);
      expect(statusOf(popup), steam).toBe('Action needed');
      expect(text(popup), steam).toContain(words[steam]);
      expect(text(popup), steam).toContain('1 sale is waiting. Send it within 11:42:00');
      expect(text(popup), steam).toContain('Not accepted in time. Cancel the offer.');
      popup.querySelector<HTMLButtonElement>('[data-testid="open-steam"]')?.click();
    }
    expect(opened).toBe(3);
    // Nothing the seller does there mends this one, and nobody is sent to make an offer by hand.
    const unreadable = draw({ steam: 'unreadable' });
    expect(text(unreadable)).toContain('Cannot read your Steam session');
    expect(unreadable.querySelector('[data-testid="open-steam"]')).toBeNull();
    // Steam not answering ends by itself.
    const silent = draw({ steam: 'unavailable', popup: { ...world.popup, sales: [protection] } });
    expect(text(silent)).toContain('Steam is not answeringWe try again by ourselves');
    expect(text(silent)).not.toContain('Action needed');
  });

  it('says what a seller still needs before their skins can go on sale', () => {
    const seller = {
      ...world.popup.seller,
      readiness: { state: 'steps_left' as const, steps: ['tradeLink' as const] },
    };
    const popup = draw({ popup: { ...world.popup, seller } });
    expect(text(popup)).toContain('Your Steam trade link is missing');
    expect(text(popup)).toContain('Signed in as Player One');
    // The offers of the sales they have go out all the same.
    expect(text(popup)).not.toContain('is waiting');
    expect(rowOf(popup, toSend)).toContain('Sending');
  });

  it('says it is reconnecting only while Steam’s page is open for it, and what buyers see meanwhile', () => {
    const since = new Date(NOW.getTime() - 42 * 60_000).toISOString();
    const hidden = { ...world.popup, steam: { state: 'ended' as const, since, hidden: true } };
    const popup = draw({ steam: 'ended', renewing: true, popup: hidden });
    expect(statusOf(popup)).toBe('Reconnecting');
    expect(text(popup)).toContain('6 listings hiddenOffline 42 min');
    expect(text(popup)).toContain('Last seen 42 min ago');
    expect(statusOf(draw({ steam: 'ended', popup: hidden }))).toBe('Action needed');
    expect(text(draw({ steam: 'ended', popup: hidden }))).toContain('6 listings hidden');
    const live = { ...hidden, steam: { ...hidden.steam, hidden: false } };
    expect(text(draw({ steam: 'ended', popup: live }))).not.toContain('hidden');
  });

  it('says a sale tried before waits for a press, and keeps Send on its row', () => {
    const pressed: string[] = [];
    const popup = draw({ tried: [toSend.orderId] }, 'overview', {
      ...noActions,
      sendSale: (id) => pressed.push(id),
    });
    expect(text(popup)).toContain('1 offer did not go out');
    expect(rowOf(popup, toSend)).toContain('The last try did not go through. Press Send.');
    popup.querySelector<HTMLButtonElement>(`[data-testid="send-${toSend.orderId}"]`)?.click();
    expect(pressed).toEqual([toSend.orderId]);
  });

  it('says of a try whose end is not known that its offer may be out, and leads to the sent offers first', () => {
    const row = rowOf(draw({ tried: [toSend.orderId], maybeOut: [toSend.orderId] }), toSend);
    expect(row).toContain('An offer for this sale may be out already. Look at your sent offers.');
    expect(row).toContain('Open offers');
    expect(row).not.toContain('did not go through');
  });

  it('says what Floatline kept of the extension’s look at each trade', () => {
    const seenAt = NOW.toISOString();
    const kept = (sale: SellerSale, trade: NonNullable<SaleFollowed['trade']>): SellerSale => ({
      ...sale,
      followed: { seenAt, trade, notTheOffer: null },
    });
    const sales = [
      kept(sent, { state: 'waiting_for_buyer', tradeOfferId: '7300000001' }),
      kept(cancel, {
        ...{ state: 'offer_ended', tradeOfferId: '7300000002', how: 'declined' },
        ...{ by: 'buyer', endedAt: null },
      }),
      kept(protection, { state: 'undone', tradeId: '5100000001', undoneAt: null }),
    ];
    const popup = draw({ popup: { ...world.popup, sales } });
    expect(rowOf(popup, sent)).toContain('With the buyer');
    expect(rowOf(popup, cancel)).toContain('The buyer declined the offer.');
    expect(rowOf(popup, protection)).toContain(
      'Steam shows this trade undone. A person at Floatline will look before this sale is paid.',
    );
    // The same from this browser's own look alone, before Floatline kept it.
    const undone = { [protection.orderId]: seen({ tradeStatus: 12 }) };
    expect(rowOf(draw({ follow: undone }), protection)).toContain('Steam shows this trade undone.');
  });

  it('offers to cancel what an ended sale left open at Steam, on the seller’s click', () => {
    const cancelled: string[] = [];
    const orderId = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c51';
    const popup = draw(
      { follow: { [orderId]: seen({ offerState: 9, leftover: ['7300000070'] }) } },
      'overview',
      { ...noActions, cancelSale: (id) => cancelled.push(id) },
    );
    expect(statusOf(popup)).toBe('Action needed');
    expect(text(popup)).toContain('Cancel 1 offer');
    expect(text(popup)).toContain(
      'This sale has ended, but your offer 7300000070 for it is still open at Steam.',
    );
    popup.querySelector<HTMLButtonElement>(`[data-testid="cancel-${orderId}"]`)?.click();
    expect(cancelled).toEqual([orderId]);
  });

  it('says which offer it canceled by itself, by the item, with nothing to press', () => {
    const orderId = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c53';
    const canceledItem = 'AK-47 | Wild Lotus (Factory New)';
    const popup = draw({
      follow: { [orderId]: seen({ reference: 'FL-ZZ2351', offerState: 6, canceledItem }) },
    });
    const row = popup.querySelector<HTMLElement>(`[data-order="${orderId}"]`);
    expect(row === null ? '' : text(row)).toBe(
      'AK-47 | Wild Lotus (Factory New)FL-ZZ2351 · Canceled an offer for a sale that ended.',
    );
    expect(row?.querySelector('button')).toBeNull();
  });

  it('says when a leftover asks for items in return, beside its Cancel', () => {
    const orderId = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c52';
    const asking = { leftover: ['7300000092'], leftoverAsking: ['7300000092'] };
    const popup = draw({ follow: { [orderId]: seen({ offerState: 2, ...asking }) } });
    expect(text(popup)).toContain('Offer 7300000092 asks for items in return');
    expect(popup.querySelector(`[data-testid="cancel-${orderId}"]`)).not.toBeNull();
  });

  it('draws what a build adds in the settings and under the form for a code, and nothing where it adds nothing', () => {
    const settings = (development: HTMLElement | null) =>
      renderPopup(pairedState, 'settings', noActions, NOW, { development });
    const unpaired = (development: HTMLElement | null) =>
      renderPopup(notLinked, 'overview', noActions, NOW, { development });
    for (const drawn of [settings, unpaired]) {
      const added = document.createElement('p');
      added.textContent = 'What a build adds';
      expect(drawn(added).contains(added)).toBe(true);
      expect(text(drawn(null))).not.toContain('What a build adds');
    }
  });

  it('says what the last send or cancel came to, and where to go instead', () => {
    const problem = { message: 'Steam did not send the offer.', retry: false };
    const failed = draw({
      follow: {
        [toSend.orderId]: seen({ step: 'send', problem, fallback: 'trade_offer_page' }),
      },
    });
    expect(rowOf(failed, toSend)).toContain('Steam did not send the offer.');
    expect(failed.querySelector(`[data-testid="fallback-${toSend.orderId}"]`)?.textContent).toBe(
      'Open in Steam',
    );
  });

  it('says so when Floatline does not answer, and asks again on a press', () => {
    let asked = 0;
    const popup = draw(
      { popup: null, problem: { message: 'Floatline cannot be reached.', retry: true } },
      'overview',
      {
        ...noActions,
        refresh: () => {
          asked += 1;
        },
      },
    );
    expect(statusOf(popup)).toBe('Not connected');
    expect(text(popup)).toContain('Floatline cannot be reached.');
    popup.querySelector<HTMLButtonElement>('.popup-card .ext-button')?.click();
    expect(asked).toBe(1);
  });

  it('asks to be linked while it is not, on the site’s Trading setup, and says why a code failed', () => {
    const popup = renderPopup(
      { ...notLinked, disconnectUnconfirmed: true },
      'overview',
      noActions,
      NOW,
      { pairProblem: 'Too many attempts. Try again in 9 minutes.' },
    );
    expect(statusOf(popup)).toBe('Not linked');
    expect(text(popup)).toContain('Link your Floatline account');
    expect(text(popup)).toContain('Too many attempts. Try again in 9 minutes.');
    expect(popup.querySelector('details')?.open).toBe(true);
    const go = [...popup.querySelectorAll('a')].find(
      (link) => link.textContent === 'Connect on Floatline',
    );
    expect(go?.getAttribute('href')).toBe(`${SITE}/account/trading-setup`);
    expect(text(popup)).toContain('Disconnect it in Account › Trading setup too.');
    expect(text(popup)).not.toMatch(/› Security|security section/i);
  });
});

describe('the welcome page', () => {
  const noSteps: WelcomeActions = {
    pair: () => undefined,
    replace: () => undefined,
    keep: () => undefined,
    finish: () => undefined,
  };

  it('says offers go out by themselves and what to check on the phone, and offers no choice', () => {
    const page = renderWelcome(pairedState, noSteps, null);
    expect(text(page)).toContain('Offers go out by themselves');
    expect(text(page)).toContain('check the item and who it goes to');
    expect(page.querySelectorAll('[role="radio"]')).toHaveLength(0);
  });

  it('marks the Steam step done only for the seller’s own account in this browser', () => {
    const step = (steam: Paired['steam']) =>
      [...renderWelcome({ ...pairedState, steam }, noSteps, null).querySelectorAll('.step')][1];
    expect(step('found')?.getAttribute('data-done')).toBe('true');
    for (const steam of ['not_checked', 'other_account', 'signed_out', 'ended'] as const) {
      expect(step(steam)?.getAttribute('data-done'), steam).toBe('false');
    }
    expect(step('other_account')?.textContent).toContain('sign in as Player One');
  });

  it('sends the seller to Trading setup to link, and names that page', () => {
    const page = renderWelcome(notLinked, noSteps, null);
    const go = [...page.querySelectorAll('a')].find(
      (link) => link.textContent === 'Connect on Floatline',
    );
    expect(go?.getAttribute('href')).toBe(`${SITE}/account/trading-setup`);
    expect(text(page)).toContain(
      'Sign in on Floatline and choose Connect the extension in Account › Trading setup.',
    );
    expect(text(page)).not.toMatch(/security section/i);
  });

  it('says what a seller still has to do on Floatline, beside a Steam account that is found', () => {
    const seller = {
      ...world.popup.seller,
      readiness: { state: 'steps_left' as const, steps: ['steamGuard' as const] },
    };
    const page = renderWelcome(
      { ...pairedState, popup: { ...world.popup, seller } },
      noSteps,
      null,
    );
    const step = page.querySelectorAll('.step')[1];
    expect(step?.getAttribute('data-done')).toBe('false');
    expect(step?.textContent).toContain('Confirm Steam Guard on Floatline.');
  });
});

describe('the trade offer panel', () => {
  const sale = world.salesToSend[0];
  if (sale === undefined) throw new Error('fixture');
  const observation = {
    partnerSteamId: '76561202254765729',
    partnerName: 'Buyer Two',
    mine: [{ appid: 730, contextid: '2', assetid: STUB_ASSETS.sold, amount: 1 }],
    theirs: [],
    myCurrencies: 0,
    theirCurrencies: 0,
    message: 'Floatline sale FL-7K2M9Q',
    holdDaysMine: 0,
    holdDaysTheirs: 0,
  };

  it('lets the seller send once every check passes, and promises no payout time', () => {
    const panel = renderTradePanel(
      sale,
      { phase: 'checking', observation, item: 'in_offer' },
      NOW,
      () => undefined,
    );
    const button = panel.querySelector('button');
    expect(button?.disabled).toBe(false);
    const words = text(panel);
    expect(words).toContain('Floatline sale FL-7K2M9Q');
    expect(words).toContain('Buyer Buyer Two, from their trade link');
    expect(words).toContain('The sold skin, float 0.031047');
    expect(words).toContain('Nothing else. You get $470.88 on Floatline');
    expect(words).toContain('Message tagged FL-7K2M9Q');
    expect(words).toContain('No trade hold');
    expect(words).toContain('Press Send offer, then confirm it in the Steam app.');
    expect(words).not.toMatch(/when Steam’s trade protection ends|escrow/i);
  });

  it('says which check fails and keeps Send off', () => {
    const panel = renderTradePanel(
      sale,
      { phase: 'checking', observation: { ...observation, message: '' }, item: 'in_offer' },
      NOW,
      () => undefined,
    );
    expect(panel.querySelector('button')?.disabled).toBe(true);
    expect(panel.querySelector('[data-check="message"]')?.getAttribute('data-state')).toBe('fail');
    expect(text(panel)).toContain('The message must carry FL-7K2M9Q.');
  });

  it('tells the seller to confirm in the app once the offer is reported', () => {
    const panel = renderTradePanel(
      sale,
      { phase: 'reported', confirmation: 'mobile', replayed: false },
      NOW,
      () => undefined,
    );
    expect(text(panel)).toContain('Offer sent and reported to Floatline as FL-7K2M9Q.');
    expect(text(panel)).toContain('confirm it in the Steam Mobile app');
  });
});

describe('the inventory overlay', () => {
  it('tags a listed copy with its price and a sold one as sold', () => {
    const listed = renderTileDecoration(copyOf(STUB_ASSETS.listed));
    expect(text(listed)).toBe('LISTED0.2655$482.95');
    const held = renderTileDecoration(copyOf(STUB_ASSETS.sold));
    expect(text(held)).toBe('SOLD0.0310');
  });

  it('invents nothing where the API has no answer', () => {
    const plain = renderTileDecoration(copyOf(STUB_ASSETS.plain));
    expect(plain.querySelector('.floatline-tile-foot')).toBeNull();
    expect(plain.querySelector('.floatline-tile-tag')).toBeNull();
  });

  it('adds up only what has a price, says what has none and how old the read is', () => {
    const bar = renderInventoryBar(
      { state: 'answered', inventory: world.inventory, siteOrigin: SITE },
      NOW,
    );
    expect(text(bar ?? document.createElement('div'))).toBe(
      'Inventory value $697.15read by Floatline 12 min ago · 2 items without a price',
    );
  });

  it('says so when Floatline could not read the inventory', () => {
    const bar = renderInventoryBar(
      {
        state: 'answered',
        inventory: { state: 'private', checkedAt: '2026-11-20T11:00:00Z' },
        siteOrigin: SITE,
      },
      NOW,
    );
    expect(text(bar ?? document.createElement('div'))).toContain('Steam says it is private');
  });

  it('opens the site’s pages from the panel, with no instant-sell figure', () => {
    const panel = renderSidePanel(
      { copy: copyOf(STUB_ASSETS.other), imageUrl: null, rarityColor: 'rgb(235, 75, 75)' },
      SITE,
    );
    const words = text(panel);
    expect(words).toContain('Wild Lotus');
    expect(words).toContain('AK-47 · Minimal Wear');
    expect(words).toContain('$219.90');
    expect(words).toContain('List on Floatline · $214.20');
    const links = [...panel.querySelectorAll('a')].map((link) => [
      link.textContent,
      link.getAttribute('href'),
    ]);
    expect(links).toEqual([
      ['List on Floatline · $214.20', 'https://floatline.test/list'],
      ['Sell instantly', 'https://floatline.test/instant-sell'],
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import { createStubWorld, STUB_ASSETS } from '../src/api/stub.ts';
import type { ExtensionInventoryCopy } from '../src/contract.ts';
import { DEVELOPMENT_EXTENSION_ID } from '../src/manifest.ts';
import type { PopupState } from '../src/messages.ts';
import { DEFAULT_SETTINGS } from '../src/messages.ts';
import { renderPopup } from '../src/popup/view.ts';
import type { PopupActions } from '../src/popup/view.ts';
import { renderWelcome } from '../src/welcome/view.ts';
import type { WelcomeActions } from '../src/welcome/view.ts';
import {
  renderInventoryBar,
  renderSidePanel,
  renderTileDecoration,
} from '../src/steam/inventory/overlay-view.ts';
import { renderTradePanel } from '../src/steam/trade-offer/panel-view.ts';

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
  openSentOffers: () => undefined,
  showView: () => undefined,
  pair: () => undefined,
  replace: () => undefined,
  keep: () => undefined,
  disconnect: () => undefined,
  saveSettings: () => undefined,
};

const pairedState: PopupState = {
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
    const unpaired: PopupState = {
      ...{ paired: false, settings: DEFAULT_SETTINGS, siteOrigin: SITE },
      disconnectUnconfirmed: false,
    };
    const welcome = {
      ...{ pair: noActions.pair, replace: noActions.replace },
      keep: noActions.keep,
    };
    for (const page of [
      renderPopup(unpaired, 'overview', noActions, NOW),
      renderWelcome(unpaired, { ...welcome, finish: noActions.openSite }, null),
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
  it('groups the open sales, with honest words for protection', () => {
    const popup = renderPopup(pairedState, 'overview', noActions, NOW);
    const words = text(popup);
    expect(words).toContain('$249.17');
    expect(words).toContain('4 sales in progress');
    // The offer goes out by itself: nobody is called to act, and Send stays for who will not wait.
    expect(words).toContain('To send1Bayonet');
    expect(words).not.toContain('Send now');
    expect(words).toContain('Offers go out by themselves. You confirm in the Steam app.');
    expect(words).toContain('Sold $482.95 · FL-7K2M9Q');
    expect(words).toContain('To cancel1');
    expect(words).toContain('Offer sent 23 min ago · confirm it in the Steam Mobile app');
    expect(words).toContain('Not accepted in time.');
    expect(words).not.toMatch(/Action needed|Cancel your offer|Cancel the offer\./);
    expect(words).toContain('Buyer accepted · you get');
    expect(words).toContain('paid after Steam’s protection');
    expect(words).toContain('not before');
    expect(words).not.toMatch(/escrow|paid when it ends|confirm delivery|prove/i);
  });

  it('says when a sale is paid by how it is followed, and nothing where both kinds stand', () => {
    const protection = world.popup.sales[3];
    if (protection === undefined) throw new Error('fixture');
    const noteOf = (...followed: boolean[]) => {
      const sales = followed.map((followedOnSteam) => ({ ...protection, followedOnSteam }));
      const state = { ...pairedState, popup: { ...world.popup, sales } };
      const popup = renderPopup(state, 'overview', noActions, NOW);
      return popup.querySelector('.popup-group-note')?.textContent ?? null;
    };
    expect(noteOf(true)).toBe('paid after Steam’s protection');
    expect(noteOf(false)).toBe('paid once tradable at the buyer');
    expect(noteOf(true, false)).toBeNull();
  });

  it('shows the sale alert with what the seller gets, and no buyer’s name', () => {
    const popup = renderPopup(pairedState, 'alert', noActions, NOW);
    const words = text(popup);
    expect(words).toContain('Item sold');
    expect(words).toContain('Tiger Tooth');
    expect(words).toContain('Fee 2.5%');
    expect(words).toContain('−$12.07');
    expect(words).toContain('$470.88');
    expect(words).toContain('left to send · FL-7K2M9Q');
    // The worker sends it by itself: the button is for who will not wait.
    expect(popup.querySelector('[data-testid="alert-send"]')?.textContent).toBe('Send now');
    expect(words).toContain(
      'Or wait: it goes out by itself within a minute. Then confirm in the Steam app.',
    );
    expect(words).not.toContain('Link verified');
  });

  it('promises no offer by itself while something stops it, and no rate it was not told', () => {
    const [sold] = world.popup.sales;
    if (sold === undefined) throw new Error('fixture');
    const alert = { ...sold, fee: { amount: '1', currency: 'USD' as const } };
    const state: PopupState = { ...pairedState, alert, steam: 'signed_out' };
    expect(text(renderPopup(state, 'alert', noActions, NOW))).not.toContain('by itself');
    expect(text(renderPopup(state, 'alert', noActions, NOW))).toContain('Fee 2.5%');
    const unsaid = { ...alert, feeBasisPoints: undefined };
    const words = text(renderPopup({ ...state, alert: unsaid }, 'alert', noActions, NOW));
    expect(words).toContain('Fee');
    expect(words).not.toContain('%');
  });

  it('offers no choice of how offers are sent, in the settings or under the sales', () => {
    const settings = renderPopup(pairedState, 'settings', noActions, NOW);
    const words = text(settings);
    expect(words).not.toMatch(/Sending offers|Automatic/);
    expect(words).not.toContain('Funds released');
    expect(words).not.toContain('Steam Market listings');
    expect(words).toContain('We never see your Steam password.');
    const overview = renderPopup(pairedState, 'overview', noActions, NOW);
    expect(overview.querySelectorAll('[role="radio"], [role="switch"]')).toHaveLength(0);
  });

  it('checks the Steam account only once it is compared and the seller’s', () => {
    const chipOf = (steam: Extract<PopupState, { paired: true }>['steam']) => {
      const chips = renderPopup({ ...pairedState, steam }, 'overview', noActions, NOW);
      const chip = chips.querySelector('.popup-chips > .ext-chip');
      return [
        chip?.textContent,
        chip?.querySelector('[data-icon]')?.getAttribute('data-icon') ?? null,
      ];
    };
    expect(chipOf('found')).toEqual(['Steam: Player One', 'check']);
    expect(chipOf('not_checked')).toEqual(['Steam not checked', null]);
    expect(chipOf('other_account')).toEqual(['Another Steam account', 'danger']);
    expect(chipOf('signed_out')).toEqual(['Steam signed out', 'danger']);
  });

  it('says a sale tried before waits for a press, and keeps Send on its row', () => {
    const toSend = world.popup.sales[0];
    if (toSend === undefined) throw new Error('fixture');
    const pressed: string[] = [];
    const popup = renderPopup(
      { ...pairedState, tried: [toSend.orderId] },
      'overview',
      { ...noActions, sendSale: (id) => pressed.push(id) },
      NOW,
    );
    const words = text(popup);
    expect(words).toContain('Send now1Action needed');
    expect(words).toContain('The last try did not go through. Press Send.');
    popup.querySelector<HTMLButtonElement>(`[data-testid="send-${toSend.orderId}"]`)?.click();
    expect(pressed).toEqual([toSend.orderId]);
  });

  it('says what Floatline kept of the extension’s look at each trade', () => {
    const [toSend, sent, cancel, protection] = world.popup.sales;
    if (
      toSend === undefined ||
      sent === undefined ||
      cancel === undefined ||
      protection === undefined
    ) {
      throw new Error('fixture');
    }
    const seenAt = NOW.toISOString();
    const popup = renderPopup(
      {
        ...pairedState,
        popup: {
          ...world.popup,
          sales: [
            toSend,
            {
              ...sent,
              followed: {
                seenAt,
                trade: { state: 'confirm_in_app', tradeOfferId: '7300000001' },
                notTheOffer: null,
              },
            },
            {
              ...cancel,
              followed: {
                seenAt,
                trade: {
                  state: 'offer_ended',
                  tradeOfferId: '7300000002',
                  how: 'declined',
                  by: 'buyer',
                  endedAt: null,
                },
                notTheOffer: null,
              },
            },
            {
              ...protection,
              followed: {
                seenAt,
                trade: { state: 'undone', tradeId: '5100000001', undoneAt: null },
                notTheOffer: null,
              },
            },
          ],
        },
      },
      'overview',
      noActions,
      NOW,
    );
    const words = text(popup);
    expect(words).toContain('Offer sent · confirm it in the Steam Mobile app');
    expect(words).toContain('The buyer declined the offer.');
    expect(words).toContain(
      'Steam shows this trade undone. A person at Floatline will look before this sale is paid.',
    );
  });

  it('offers to cancel what an ended sale left open at Steam, on the seller’s click', () => {
    const cancelled: string[] = [];
    const orderId = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c51';
    const popup = renderPopup(
      {
        ...pairedState,
        follow: {
          [orderId]: {
            step: 'watch',
            offerState: 9,
            tradeStatus: null,
            problem: null,
            fallback: null,
            reference: 'FL-ZZ2349',
            leftover: ['7300000070'],
            leftoverAsking: [],
            canceledItem: null,
          },
        },
      },
      'overview',
      { ...noActions, cancelSale: (id) => cancelled.push(id) },
      NOW,
    );
    expect(text(popup)).toContain('Left open at Steam');
    expect(text(popup)).toContain(
      'This sale has ended, but your offer 7300000070 for it is still open at Steam.',
    );
    popup.querySelector<HTMLButtonElement>(`[data-testid="cancel-${orderId}"]`)?.click();
    expect(cancelled).toEqual([orderId]);
  });

  it('says which offer it canceled by itself, by the item, with nothing to press', () => {
    const orderId = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c53';
    const popup = renderPopup(
      {
        ...pairedState,
        follow: {
          [orderId]: {
            step: 'watch',
            offerState: 6,
            tradeStatus: null,
            problem: null,
            fallback: null,
            reference: 'FL-ZZ2351',
            leftover: [],
            leftoverAsking: [],
            canceledItem: 'AK-47 | Wild Lotus (Factory New)',
          },
        },
      },
      'overview',
      noActions,
      NOW,
    );
    const row = popup.querySelector<HTMLElement>(`[data-order="${orderId}"]`);
    expect(row === null ? '' : text(row)).toBe(
      'AK-47 | Wild Lotus (Factory New)FL-ZZ2351 · Canceled an offer for a sale that ended.',
    );
    expect(row?.querySelector('button')).toBeNull();
  });

  it('says when a leftover asks for items in return, beside its Cancel', () => {
    const orderId = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c52';
    const popup = renderPopup(
      {
        ...pairedState,
        follow: {
          [orderId]: {
            step: 'watch',
            offerState: 2,
            tradeStatus: null,
            problem: null,
            fallback: null,
            reference: 'FL-ZZ2350',
            leftover: ['7300000092'],
            leftoverAsking: ['7300000092'],
            canceledItem: null,
          },
        },
      },
      'overview',
      noActions,
      NOW,
    );
    expect(text(popup)).toContain('Offer 7300000092 asks for items in return');
    expect(popup.querySelector(`[data-testid="cancel-${orderId}"]`)).not.toBeNull();
  });

  it('draws what a build adds in the settings and under the pairing form, and nothing where it adds nothing', () => {
    const settings = (development: HTMLElement | null) =>
      renderPopup(pairedState, 'settings', noActions, NOW, { development });
    const unpaired = (development: HTMLElement | null) =>
      renderPopup(
        {
          paired: false,
          settings: DEFAULT_SETTINGS,
          siteOrigin: SITE,
          disconnectUnconfirmed: false,
        },
        'overview',
        noActions,
        NOW,
        { development },
      );
    for (const draw of [settings, unpaired]) {
      const added = document.createElement('p');
      added.textContent = 'What a build adds';
      expect(draw(added).contains(added)).toBe(true);
      expect(text(draw(null))).not.toContain('What a build adds');
    }
  });

  it('says when the Steam session has ended, with one button to Steam’s own page', () => {
    let opened = 0;
    const popup = renderPopup(
      { ...pairedState, steam: 'ended' },
      'overview',
      {
        ...noActions,
        openSteam: () => {
          opened += 1;
        },
      },
      NOW,
    );
    expect(text(popup)).toContain('Your Steam session ended.');
    expect(text(popup)).not.toContain('not answering');
    const buttons = [...popup.querySelectorAll('button')].filter(
      (button) => button.textContent === 'Open Steam',
    );
    expect(buttons).toHaveLength(1);
    buttons[0]?.click();
    expect(opened).toBe(1);
  });

  it('says when the extension cannot read the Steam session, and sends no one to make an offer by hand', () => {
    const popup = renderPopup({ ...pairedState, steam: 'unreadable' }, 'overview', noActions, NOW);
    expect(text(popup)).toContain('Cannot read your Steam session.');
    expect(text(popup)).not.toContain('Steam’s own page');
  });

  it('says when Steam is signed out or another account, and what the follow found', () => {
    const signedOut = renderPopup(
      { ...pairedState, steam: 'signed_out' },
      'overview',
      noActions,
      NOW,
    );
    expect(text(signedOut)).toContain('Steam is signed out in this browser. Sign in as Player One');
    expect(text(signedOut)).toContain('Steam signed out');
    const other = renderPopup(
      { ...pairedState, steam: 'other_account' },
      'overview',
      noActions,
      NOW,
    );
    expect(text(other)).toContain('Steam is signed in to another account in this browser.');
    // Nothing goes by itself then: the seller is called to act.
    expect(text(other)).toContain('Send now1Action needed');
    expect(text(other)).toContain('Cancel your offer1Action needed');
    const protection = world.popup.sales[3];
    const toSend = world.popup.sales[0];
    if (protection === undefined || toSend === undefined) throw new Error('fixture');
    const followed = renderPopup(
      {
        ...pairedState,
        follow: {
          [protection.orderId]: {
            step: 'watch',
            offerState: 3,
            tradeStatus: 12,
            problem: null,
            fallback: null,
            reference: 'FL-M9TB4E',
            leftover: [],
            leftoverAsking: [],
            canceledItem: null,
          },
          [toSend.orderId]: {
            step: 'send',
            offerState: null,
            tradeStatus: null,
            problem: { message: 'Steam did not send the offer.', retry: false },
            fallback: 'trade_offer_page',
            reference: 'FL-7K2M9Q',
            leftover: [],
            leftoverAsking: [],
            canceledItem: null,
          },
        },
      },
      'overview',
      noActions,
      NOW,
    );
    expect(text(followed)).toContain(
      'Steam shows this trade undone. A person at Floatline will look before this sale is paid.',
    );
    expect(text(followed)).toContain('Steam did not send the offer.');
    expect(followed.querySelector(`[data-testid="fallback-${toSend.orderId}"]`)?.textContent).toBe(
      'Open in Steam',
    );
  });

  it('asks to be paired while it is not', () => {
    const popup = renderPopup(
      {
        paired: false,
        settings: DEFAULT_SETTINGS,
        siteOrigin: SITE,
        disconnectUnconfirmed: true,
      },
      'overview',
      noActions,
      NOW,
      { pairProblem: 'Too many attempts. Try again in 9 minutes.' },
    );
    expect(text(popup)).toContain('Pair with Floatline');
    expect(text(popup)).toContain('Too many attempts. Try again in 9 minutes.');
  });

  it('sends the seller to Trading setup to pair, where the site offers it, and names that page', () => {
    const popup = renderPopup(
      {
        paired: false,
        settings: DEFAULT_SETTINGS,
        siteOrigin: SITE,
        disconnectUnconfirmed: true,
      },
      'overview',
      noActions,
      NOW,
    );
    const open = [...popup.querySelectorAll('a')].find(
      (link) => link.textContent === 'Open Floatline',
    );
    expect(open?.getAttribute('href')).toBe(`${SITE}/account/trading-setup`);
    expect(text(popup)).toContain(
      'Sign in on Floatline and choose Connect the extension in Account › Trading setup.',
    );
    expect(text(popup)).toContain('until you disconnect it in Account › Trading setup.');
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
    const step = (steam: Extract<PopupState, { paired: true }>['steam']) =>
      [...renderWelcome({ ...pairedState, steam }, noSteps, null).querySelectorAll('.step')][1];
    expect(step('found')?.getAttribute('data-done')).toBe('true');
    for (const steam of ['not_checked', 'other_account', 'signed_out', 'ended'] as const) {
      expect(step(steam)?.getAttribute('data-done'), steam).toBe('false');
    }
    expect(step('other_account')?.textContent).toContain('sign in as Player One');
  });

  it('sends the seller to Trading setup to pair, and names that page', () => {
    const page = renderWelcome(
      {
        paired: false,
        settings: DEFAULT_SETTINGS,
        siteOrigin: SITE,
        disconnectUnconfirmed: false,
      },
      noSteps,
      null,
    );
    const open = [...page.querySelectorAll('a')].find(
      (link) => link.textContent === 'Open Floatline',
    );
    expect(open?.getAttribute('href')).toBe(`${SITE}/account/trading-setup`);
    expect(text(page)).toContain(
      'Sign in on Floatline and choose Connect the extension in Account › Trading setup.',
    );
    expect(text(page)).not.toMatch(/security section/i);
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
    expect(words).toContain('Buyer matches trade link');
    expect(words).toContain('Buyer Two');
    expect(words).toContain('float 0.031047');
    expect(words).toContain('No trade hold');
    expect(words).toContain('You get $470.88 after Steam’s protection.');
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

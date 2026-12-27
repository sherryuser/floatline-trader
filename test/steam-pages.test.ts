import { afterEach, describe, expect, it, vi } from 'vitest';
import { startKeyWarning } from '../src/steam/api-key/warning.ts';
import { isOwnInventory, readInventoryTiles } from '../src/steam/inventory/page.ts';
import { readSentOffers } from '../src/steam/sent-offers/page.ts';
import { observeTradeOffer, readSendAnswer } from '../src/steam/trade-offer/observe.ts';
import { fixturePage } from './support/fixtures.ts';

const TRADE_LINK = 'https://steamcommunity.com/tradeoffer/new/?partner=4294500001&token=Xq7Lm2Pe';

describe('reading the trade offer page', () => {
  it('reads the partner, the empty offer, the message and the holds from Steam’s variables', () => {
    const page = fixturePage('trade-offer', TRADE_LINK);
    const seen = observeTradeOffer(page.window, page.window.document);
    expect(seen).toEqual({
      partnerSteamId: '76561202254765729',
      partnerName: 'Buyer Two',
      mine: [],
      theirs: [],
      myCurrencies: 0,
      theirCurrencies: 0,
      message: '',
      holdDaysMine: 0,
      holdDaysTheirs: 0,
    });
  });

  it('sees a copy put in the offer with Steam’s own function, and the message typed', async () => {
    const page = fixturePage('trade-offer', TRADE_LINK);
    const window = page.window;
    const select: unknown = Reflect.get(window, 'TradePageSelectInventory');
    const move: unknown = Reflect.get(window, 'MoveItemToTrade');
    if (typeof select !== 'function' || typeof move !== 'function') throw new Error('fixture');
    Reflect.apply(select, window, [null, 730, '2']);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const element = window.document.getElementById('item730_2_41000000017');
    Reflect.apply(move, window, [element]);
    const note = window.document.getElementById('trade_offer_note');
    Reflect.set(note ?? {}, 'value', 'Floatline sale FL-7K2M9Q');
    const seen = observeTradeOffer(window, window.document);
    expect(seen.mine).toEqual([{ appid: 730, contextid: '2', assetid: '41000000017', amount: 1 }]);
    expect(seen.message).toBe('Floatline sale FL-7K2M9Q');
  });

  it('reads a hold Steam would put on the trade', () => {
    const page = fixturePage('trade-offer', TRADE_LINK, [
      ['var g_daysTheirEscrow = 0;', 'var g_daysTheirEscrow = 7;'],
    ]);
    expect(observeTradeOffer(page.window, page.window.document).holdDaysTheirs).toBe(7);
  });

  it('reads nothing from a page without Steam’s variables', () => {
    const page = fixturePage('inventory', 'https://steamcommunity.com/id/someone/inventory/');
    const seen = observeTradeOffer(page.window, page.window.document);
    expect(seen.partnerSteamId).toBeNull();
    expect(seen.holdDaysMine).toBeNull();
    expect(seen.mine).toEqual([]);
  });

  it('reads Steam’s answer to sending: the id and what the app must confirm', () => {
    expect(readSendAnswer({ tradeofferid: '7300000009', needs_mobile_confirmation: true })).toEqual(
      { state: 'sent', tradeOfferId: '7300000009', confirmation: 'mobile' },
    );
    expect(readSendAnswer({ tradeofferid: '7300000009', needs_email_confirmation: true })).toEqual({
      state: 'sent',
      tradeOfferId: '7300000009',
      confirmation: 'email',
    });
    expect(readSendAnswer({ tradeofferid: '7300000009' })).toEqual({
      state: 'sent',
      tradeOfferId: '7300000009',
      confirmation: 'none',
    });
    expect(readSendAnswer({ strError: 'There was an error' })).toEqual({ state: 'unreadable' });
  });

  it('never reads the session id: no page variable it reads is the session', async () => {
    const { TRADE_PAGE_VARIABLES } = await import('../src/steam/trade-offer/observe.ts');
    expect(TRADE_PAGE_VARIABLES).not.toContain('g_sessionID');
  });
});

describe('reading the inventory page', () => {
  const url = 'https://steamcommunity.com/id/someone/inventory/';

  it('knows the seller’s own inventory from Steam’s own word', () => {
    expect(isOwnInventory(fixturePage('inventory', url).window.document)).toBe(true);
    const someoneElse = fixturePage('inventory', url, [
      ['var g_bViewingOwnProfile = true;', 'var g_bViewingOwnProfile = false;'],
    ]);
    expect(isOwnInventory(someoneElse.window.document)).toBe(false);
  });

  it('reads the tradable tiles with their rarity color and picture, and leaves protected ones', () => {
    const tiles = readInventoryTiles(fixturePage('inventory', url).window.document);
    expect(tiles.map((tile) => tile.assetId)).toEqual([
      '41000000033',
      '41000000025',
      '41000000017',
      '41000000041',
      '41000000099',
    ]);
    expect(tiles[0]?.rarityColor).toBe('rgb(235, 75, 75)');
    expect(tiles[0]?.imageUrl).toBe('https://images.floatline.test/awp.png');
  });
});

describe('reading the sent offers page', () => {
  it('reads each offer, whether the app must confirm it, and whether it can be cancelled', () => {
    const page = fixturePage(
      'sent-offers',
      'https://steamcommunity.com/id/someone/tradeoffers/sent/',
    );
    const offers = readSentOffers(page.window.document).map((offer) => ({
      id: offer.tradeOfferId,
      awaiting: offer.awaitingMobileConfirmation,
      cancellable: offer.cancellable,
    }));
    expect(offers).toEqual([
      { id: '7300000002', awaiting: false, cancellable: true },
      { id: '7300000001', awaiting: true, cancellable: true },
      { id: '7300000003', awaiting: false, cancellable: true },
    ]);
  });
});

describe('the warning on Steam’s API key page', () => {
  /** The page with the warning on it, and all that was said to the worker. */
  function warned(
    fixture: 'api-key' | 'api-key-none',
    changes: readonly (readonly [string, string])[] = [],
  ) {
    const said: unknown[] = [];
    const sendMessage = (message: unknown) => {
      said.push(message);
      return Promise.resolve({ done: true });
    };
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    const { document } = fixturePage(
      fixture,
      'https://steamcommunity.com/dev/apikey',
      changes,
    ).window;
    startKeyWarning(document);
    const root = document.getElementById('floatline-api-key-warning')?.shadowRoot;
    if (root === null || root === undefined) throw new Error('No warning');
    const press = (words: string) => {
      [...root.querySelectorAll('button')].find((one) => one.textContent === words)?.click();
    };
    return {
      said,
      document,
      press,
      text: root.querySelector('.warning')?.textContent ?? '',
      buttons: [...root.querySelectorAll('button')].map((button) => button.textContent),
    };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offers to revoke the key there is, and tells the worker that it is on the page and nothing else', () => {
    const { text, buttons, said, press, document } = warned('api-key');
    expect(text).toContain('Floatline never needs your Steam API key');
    expect(text).toContain('A key you don’t remember making? Revoke it now.');
    expect(text).not.toMatch(/MADE-UP|steam-trade-check/);
    expect(buttons).toEqual(['Revoke my key', 'I made it myself']);
    expect(said).toEqual([{ kind: 'key_page', warns: true }]);
    press('I made it myself');
    expect(document.getElementById('floatline-api-key-warning')).toBeNull();
    expect(said).toEqual([
      { kind: 'key_page', warns: true },
      { kind: 'key_page', warns: false },
    ]);
  });

  it('warns with nothing to press where there is no key, or where the page is not the one we know', () => {
    const denied = [['/dev/registerkey', '/dev/somewhere-else']] as const;
    const elsewhere = [
      ['https://steamcommunity.com/dev/revokekey', '/other?next=/dev/revokekey'],
    ] as const;
    for (const { text, buttons, said } of [
      warned('api-key-none'),
      warned('api-key-none', denied),
      warned('api-key', elsewhere),
    ]) {
      expect(text).toContain('If a website told you to paste a key, close this page.');
      expect(text).not.toContain('Revoke');
      expect(buttons).toEqual([]);
      expect(said).toEqual([{ kind: 'key_page', warns: true }]);
    }
  });
});

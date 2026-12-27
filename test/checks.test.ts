import { describe, expect, it } from 'vitest';
import { accountIdOfSteamId, allPass, checkOffer, offerMessage } from '../src/sale/checks.ts';
import type { CheckOutcome, TradeOfferObservation } from '../src/sale/checks.ts';

const expected = {
  partnerAccountId: 4_294_500_001,
  assetId: '41000000017',
  reference: 'FL-7K2M9Q',
};

const right: TradeOfferObservation = {
  partnerSteamId: '76561202254765729',
  partnerName: 'Buyer Two',
  mine: [{ appid: 730, contextid: '2', assetid: '41000000017', amount: 1 }],
  theirs: [],
  myCurrencies: 0,
  theirCurrencies: 0,
  message: 'Floatline sale FL-7K2M9Q',
  holdDaysMine: 0,
  holdDaysTheirs: 0,
};

function failing(outcomes: readonly CheckOutcome[]) {
  return outcomes.flatMap((outcome) =>
    outcome.state === 'fail' ? [{ id: outcome.id, why: outcome.why }] : [],
  );
}

describe('the checks before an offer is sent', () => {
  it('pass for an offer to the buyer giving exactly the sold copy with the reference', () => {
    const outcomes = checkOffer(right, expected);
    expect(allPass(outcomes)).toBe(true);
    expect(outcomes.map((outcome) => outcome.id)).toEqual([
      'partner',
      'item',
      'nothing_else',
      'message',
      'no_hold',
    ]);
  });

  it('fail when the offer goes to another Steam account', () => {
    expect(
      failing(checkOffer({ ...right, partnerSteamId: '76561202254765734' }, expected)),
    ).toEqual([{ id: 'partner', why: 'This offer goes to another Steam account, not the buyer.' }]);
  });

  it('fail when the page names no partner', () => {
    expect(failing(checkOffer({ ...right, partnerSteamId: null }, expected))[0]?.id).toBe(
      'partner',
    );
  });

  it('fail when the sold copy is not in the offer yet', () => {
    expect(failing(checkOffer({ ...right, mine: [] }, expected))).toEqual([
      { id: 'item', why: 'The sold item is not in the offer yet.' },
    ]);
  });

  it('fail when another copy is in the offer instead of the sold one', () => {
    const outcomes = checkOffer(
      { ...right, mine: [{ appid: 730, contextid: '2', assetid: '41000000025', amount: 1 }] },
      expected,
    );
    expect(failing(outcomes).map((item) => item.id)).toEqual(['item', 'nothing_else']);
  });

  it('fail when the copy comes from the trade-protected inventory', () => {
    const outcomes = checkOffer(
      { ...right, mine: [{ appid: 730, contextid: '16', assetid: '41000000017', amount: 1 }] },
      expected,
    );
    expect(failing(outcomes)).toEqual([
      { id: 'item', why: 'The item in the offer is not from your tradable CS2 inventory.' },
    ]);
  });

  it('fail when the offer gives anything more, an item or currency', () => {
    const extraItem = checkOffer(
      {
        ...right,
        mine: [...right.mine, { appid: 730, contextid: '2', assetid: '41000000025', amount: 1 }],
      },
      expected,
    );
    expect(failing(extraItem).map((item) => item.id)).toEqual(['nothing_else']);
    expect(failing(checkOffer({ ...right, myCurrencies: 1 }, expected))[0]?.id).toBe(
      'nothing_else',
    );
  });

  it('fail when the offer asks the buyer for anything', () => {
    const asks = checkOffer(
      { ...right, theirs: [{ appid: 730, contextid: '2', assetid: '51000000001', amount: 1 }] },
      expected,
    );
    expect(failing(asks)).toEqual([
      {
        id: 'nothing_else',
        why: 'The offer asks the buyer for something. It must ask for nothing.',
      },
    ]);
    expect(failing(checkOffer({ ...right, theirCurrencies: 1 }, expected))[0]?.id).toBe(
      'nothing_else',
    );
  });

  it('fail when the message does not carry the reference as a word of its own', () => {
    expect(failing(checkOffer({ ...right, message: '' }, expected))).toEqual([
      { id: 'message', why: 'The message must carry FL-7K2M9Q.' },
    ]);
    expect(failing(checkOffer({ ...right, message: 'FL-7K2M9QX' }, expected))[0]?.id).toBe(
      'message',
    );
  });

  it('fail when Steam would hold the trade on either side, or does not say', () => {
    expect(failing(checkOffer({ ...right, holdDaysTheirs: 3 }, expected))).toEqual([
      {
        id: 'no_hold',
        why: 'Steam would hold this trade for 3 days. A Floatline sale needs a trade Steam does not hold.',
      },
    ]);
    expect(failing(checkOffer({ ...right, holdDaysMine: 1 }, expected))[0]?.id).toBe('no_hold');
    expect(failing(checkOffer({ ...right, holdDaysMine: null }, expected))[0]?.id).toBe('no_hold');
  });

  it('write the reference into the message exactly as given', () => {
    expect(offerMessage('FL-7K2M9Q')).toBe('Floatline sale FL-7K2M9Q');
  });
});

describe('Steam account numbers', () => {
  it('turn a SteamID64 into the account id a trade link names', () => {
    expect(accountIdOfSteamId('76561202254765729')).toBe(4_294_500_001);
    // Account number 0: what every other is counted from, and nobody's.
    expect(accountIdOfSteamId(String(76_561_197_960_265_728n))).toBeNull();
    expect(accountIdOfSteamId('not a number')).toBeNull();
  });
});

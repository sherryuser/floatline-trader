import { describe, expect, it } from 'vitest';
import { steamTradeLink } from '../src/sale/trade-link.ts';

const GOOD = 'https://steamcommunity.com/tradeoffer/new/?partner=4294500001&token=Xq7Lm2Pe';

describe('a buyer’s trade link', () => {
  it('is opened as rebuilt from its partner and token', () => {
    expect(steamTradeLink(GOOD)).toEqual({
      url: GOOD,
      partnerAccountId: 4_294_500_001,
      token: 'Xq7Lm2Pe',
    });
    expect(
      steamTradeLink('https://steamcommunity.com/tradeoffer/new/?token=a_b-C&partner=4294500007')
        ?.url,
    ).toBe('https://steamcommunity.com/tradeoffer/new/?partner=4294500007&token=a_b-C');
  });

  it.each([
    ['another host', 'https://example.com/tradeoffer/new/?partner=4294500001&token=a'],
    ['plain http', 'http://steamcommunity.com/tradeoffer/new/?partner=4294500001&token=a'],
    [
      'a look-alike host',
      'https://steamcommunity.com.evil.example/tradeoffer/new/?partner=4294500001&token=a',
    ],
    ['a sub-domain', 'https://evil.steamcommunity.com/tradeoffer/new/?partner=4294500001&token=a'],
    [
      'credentials',
      'https://user:pass@steamcommunity.com/tradeoffer/new/?partner=4294500001&token=a',
    ],
    ['a port', 'https://steamcommunity.com:8443/tradeoffer/new/?partner=4294500001&token=a'],
    ['an extra parameter', `${GOOD}&forward=https://example.com`],
    ['a repeated parameter', `${GOOD}&partner=4294500004`],
    ['a fragment', `${GOOD}#x`],
    ['an encoded path', 'https://steamcommunity.com/tradeoffer%2Fnew/?partner=4294500001&token=a'],
    ['a longer path', 'https://steamcommunity.com/tradeoffer/new/send?partner=4294500001&token=a'],
    [
      'a partner that is not a number',
      'https://steamcommunity.com/tradeoffer/new/?partner=1e3&token=a',
    ],
    [
      'a partner too large',
      'https://steamcommunity.com/tradeoffer/new/?partner=4294967296&token=a',
    ],
    [
      'a token with other characters',
      'https://steamcommunity.com/tradeoffer/new/?partner=4294500001&token=a%20b',
    ],
    ['no token', 'https://steamcommunity.com/tradeoffer/new/?partner=4294500001'],
    ['javascript', 'javascript:alert(1)'],
    ['nonsense', 'not a link'],
  ])('is refused with %s', (_case, link) => {
    expect(steamTradeLink(link)).toBeNull();
  });
});

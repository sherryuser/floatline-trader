import { describe, expect, it } from 'vitest';
import { readTypedCode } from '../src/sale/pairing-code.ts';
import {
  formatAgo,
  formatCountdown,
  formatFloat,
  formatHoursLeft,
  formatMoney,
  formatMoneyShort,
  formatRate,
  formatSpan,
  nameParts,
  sumMoney,
} from '../src/ui/format.ts';

const usd = (amount: string) => ({ amount, currency: 'USD' as const });

describe('amounts', () => {
  it('are written from whole cents, exactly', () => {
    expect(formatMoney(usd('176585'))).toBe('$1,765.85');
    expect(formatMoney(usd('5'))).toBe('$0.05');
    expect(formatMoney(usd('900719925474099312'))).toBe('$9,007,199,254,740,993.12');
    // Where there is little room.
    expect(['99999', '100000', '231599'].map((amount) => formatMoneyShort(usd(amount)))).toEqual([
      '$999.99',
      '$1,000',
      '$2,315',
    ]);
  });

  it('add up in one currency only', () => {
    expect(sumMoney([usd('48295'), usd('21420')])).toEqual(usd('69715'));
    expect(sumMoney([])).toBeNull();
    expect(sumMoney([usd('1'), { amount: '1', currency: 'UZS' }])).toBeNull();
  });

  it('show a fee at the sale’s own rate, whole or not', () => {
    const rates = [250, 300, 275, 1_000, 50, 5, 0].map(formatRate);
    expect(rates).toEqual(['2.5%', '3%', '2.75%', '10%', '0.5%', '0.05%', '0%']);
  });
});

describe('times', () => {
  const now = new Date('2026-11-20T12:00:00Z');

  it('count down to a deadline, and stop at zero', () => {
    expect(formatCountdown(new Date('2026-11-20T23:42:08Z'), now)).toBe('11:42:08');
    expect(formatCountdown(new Date('2026-11-20T11:00:00Z'), now)).toBe('0:00:00');
    expect(formatCountdown(new Date('2026-11-20T15:12:40Z'), now)).toBe('3:12:40');
    expect(formatHoursLeft(new Date('2026-11-20T23:42:08Z'), now)).toBe('11:42');
  });

  it('say how long ago', () => {
    expect(formatAgo(new Date('2026-11-20T11:58:00Z'), now)).toBe('2 min ago');
    expect(formatAgo(new Date('2026-11-20T11:59:30Z'), now)).toBe('just now');
    expect(formatAgo(new Date('2026-11-20T09:00:00Z'), now)).toBe('3 h ago');
    expect(formatAgo(new Date('2026-11-18T12:00:00Z'), now)).toBe('2 days ago');
    expect(formatSpan(new Date('2026-11-20T11:59:52Z'), now)).toBe('8 s');
  });
});

describe('floats and names', () => {
  it('cut a float to its digits without rounding it up', () => {
    expect(formatFloat(0.148712, 4)).toBe('0.1487');
    expect(formatFloat(0.0699999, 4)).toBe('0.0699');
    expect(formatFloat(0.031047, 6)).toBe('0.031047');
  });

  it('split a market name into the name and its wear', () => {
    expect(nameParts('StatTrak™ AK-47 | Wild Lotus (Minimal Wear)')).toEqual({
      name: 'StatTrak™ AK-47 | Wild Lotus',
      wear: 'MW',
    });
    expect(nameParts('Sticker | Crown (Foil)')).toEqual({
      name: 'Sticker | Crown (Foil)',
      wear: null,
    });
  });
});

describe('a typed pairing code', () => {
  it('is taken in upper case without spaces or hyphens', () => {
    expect(readTypedCode(' k7m3-pq2w ')).toEqual({ ok: true, code: 'K7M3PQ2W' });
  });

  it('is refused, saying which characters a code has, with any other character', () => {
    const refused = readTypedCode('K7M3PQ2O');
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.message).toBe(
      'A code is 8 characters: the digits 2 to 9 and the letters A to Z without I, L and O.',
    );
    expect(readTypedCode('K7M3PQ21').ok).toBe(false);
  });

  it('is refused when it is not eight characters long', () => {
    const short = readTypedCode('K7M3');
    expect(!short.ok && short.message).toContain('This one has 4.');
  });
});

/**
 * How the extension writes amounts, times, floats and names. Amounts stay whole numbers of cents
 * (bigint) from the API to the screen: Intl formats their exact decimal text, never a float.
 */
import type { Money, Wear } from '../contract.ts';

const EXPONENT = 2;

function decimalOf(amount: bigint): string {
  const negative = amount < 0n;
  const digits = (negative ? -amount : amount).toString().padStart(EXPONENT + 1, '0');
  const whole = digits.slice(0, -EXPONENT);
  const fraction = digits.slice(-EXPONENT);
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

function isDecimal(text: string): text is `${number}` {
  return /^-?\d+\.\d+$/.test(text);
}

/** "$1,765.85". */
export function formatMoney(money: Money): string {
  const decimal = decimalOf(BigInt(money.amount));
  if (!isDecimal(decimal)) throw new Error(`Not a decimal: ${decimal}`);
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: money.currency }).format(
    decimal,
  );
}

/** "$482.95", and from a thousand on without its cents, cut and never rounded up: "$2,315". For where there is little room. */
export function formatMoneyShort(money: Money): string {
  const whole = BigInt(money.amount) / 100n;
  if (whole < 1000n) return formatMoney(money);
  const digits = { style: 'currency', currency: money.currency, maximumFractionDigits: 0 } as const;
  return new Intl.NumberFormat('en-US', digits).format(whole);
}

/** The sum of amounts in one currency; null when there are none or the currencies differ. */
export function sumMoney(amounts: readonly Money[]): Money | null {
  const first = amounts[0];
  if (first === undefined) return null;
  if (amounts.some((money) => money.currency !== first.currency)) return null;
  const total = amounts.reduce((sum, money) => sum + BigInt(money.amount), 0n);
  return { amount: total.toString(), currency: first.currency };
}

/** A sale's fee rate as people read it: 250 basis points are "2.5%". Never worked out from amounts, which are whole cents. */
export function formatRate(basisPoints: number): string {
  const hundredths = String(basisPoints % 100).padStart(2, '0');
  return `${Math.floor(basisPoints / 100)}.${hundredths}`.replace(/\.?0+$/, '') + '%';
}

/** "11:42:08" left until `until`, "3:12:40" under ten hours, or "0:00:00" once it has passed. */
export function formatCountdown(until: Date, now: Date): string {
  const seconds = Math.max(0, Math.floor((until.getTime() - now.getTime()) / 1000));
  const [minutes, rest] = [Math.floor((seconds % 3600) / 60), seconds % 60];
  const parts = [minutes, rest].map((part) => String(part).padStart(2, '0'));
  return [Math.floor(seconds / 3600), ...parts].join(':');
}

/** The same without its seconds, for a row: "11:42", or "0:00". */
export function formatHoursLeft(until: Date, now: Date): string {
  return formatCountdown(until, now).replace(/:\d\d$/, '');
}

/** "8 s", "2 min", "3 h", "4 days"; no less than a second. */
export function formatSpan(from: Date, to: Date): string {
  const seconds = Math.max(1, Math.floor((to.getTime() - from.getTime()) / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}

/** "just now", "2 min ago", "3 h ago", "4 days ago". */
export function formatAgo(then: Date, now: Date): string {
  return now.getTime() - then.getTime() < 60_000 ? 'just now' : `${formatSpan(then, now)} ago`;
}

/** "27 Nov" in the seller's own time zone. */
export function formatDay(at: Date): string {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(at);
}

/** "14:05" in the seller's own time zone. */
export function formatTime(at: Date): string {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(at);
}

/** "27 Nov, 14:05" in the seller's own time zone. */
export function formatDateTime(at: Date): string {
  return `${formatDay(at)}, ${formatTime(at)}`;
}

/** A float as Steam reports it, cut (never rounded up) to `digits` decimals. */
export function formatFloat(float: number, digits: 4 | 6): string {
  const factor = 10 ** digits;
  return (Math.floor(float * factor) / factor).toFixed(digits);
}

/** Where a float sits on the wear bar, as a CSS percentage. */
export function floatPosition(float: number): string {
  return `${(Math.min(1, Math.max(0, float)) * 100).toFixed(1)}%`;
}

export const WEAR_NAMES: Readonly<Record<Wear, string>> = {
  FN: 'Factory New',
  MW: 'Minimal Wear',
  FT: 'Field-Tested',
  WW: 'Well-Worn',
  BS: 'Battle-Scarred',
};

const WEARS: readonly Wear[] = ['FN', 'MW', 'FT', 'WW', 'BS'];

/** A market hash name without its wear, and that: "AK-47 | Wild Lotus (Minimal Wear)" is "AK-47 | Wild Lotus", MW. */
export function nameParts(marketHashName: string): {
  readonly name: string;
  readonly wear: Wear | null;
} {
  const inBrackets = /\s\(([^()]+)\)$/.exec(marketHashName);
  const wear = WEARS.find((one) => WEAR_NAMES[one] === inBrackets?.[1]) ?? null;
  return {
    name: wear === null ? marketHashName : marketHashName.slice(0, inBrackets?.index),
    wear,
  };
}

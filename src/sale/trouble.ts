/**
 * What stands in the way of a seller's sales, the worst first: said by the popup, with its one way out, and on the
 * toolbar's badge. Steam not answering is none: it ends by itself, and there is nothing to do about it.
 */
import type { SellerReadiness, SteamSight } from '../contract.ts';
import type { SteamAccountState } from '../messages.ts';

export type Trouble =
  | {
      readonly kind: 'steam';
      readonly account: Extract<
        SteamAccountState,
        'signed_out' | 'other_account' | 'ended' | 'unreadable'
      >;
    }
  | { readonly kind: 'step'; readonly step: 'tradeLink' | 'steamGuard' };

export function troubleOf(
  here: SteamAccountState,
  { readiness, steam }: { readonly readiness: SellerReadiness; readonly steam: SteamSight | null },
): Trouble | null {
  // Floatline hears of an ended session before a follow does, which needs a sale to follow.
  const account = here === 'found' && steam?.state === 'ended' ? 'ended' : here;
  switch (account) {
    case 'signed_out':
    case 'other_account':
    case 'ended':
    case 'unreadable':
      return { kind: 'steam', account };
    case 'found':
    case 'not_checked':
    case 'unavailable':
      break;
  }
  const missing = readiness.state === 'ready' ? [] : readiness.steps;
  for (const step of ['tradeLink', 'steamGuard'] as const) {
    if (missing.includes(step)) return { kind: 'step', step };
  }
  return null;
}

/** Whether opening Steam's own page mends it: a session that ended, or one the seller is to sign in to. */
export function isSignIn(trouble: Trouble): boolean {
  return (
    trouble.kind === 'steam' && (trouble.account === 'ended' || trouble.account === 'signed_out')
  );
}

/** Said of each where there is room for a few words only: the badge's own. */
export function troubleTitle(trouble: Trouble): string {
  if (trouble.kind === 'step') {
    return trouble.step === 'tradeLink' ? 'Trade link needed' : 'Steam Guard needed';
  }
  switch (trouble.account) {
    case 'signed_out':
    case 'ended':
      return 'Open Steam';
    case 'other_account':
      return 'Another Steam account';
    case 'unreadable':
      return 'Cannot read Steam';
  }
}

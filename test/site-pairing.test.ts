import { describe, expect, it } from 'vitest';
import {
  answerToSite,
  byHandOrderFromSite,
  isLookFromSite,
  pairingCodeFromSite,
  sendAnswerToSite,
  sendOrderFromSite,
} from '../src/background/site-pairing.ts';

const SITES = ['http://127.0.0.1:3100', 'http://localhost:3100'];
const message = {
  type: 'floatline/pair',
  version: 1,
  code: 'K7M3PQ2W',
  expiresAt: '2026-11-20T12:10:00.000Z',
};

describe('the pairing channel with the site', () => {
  it('takes the code from the site’s own origin, in the site’s shape', () => {
    expect(pairingCodeFromSite(message, 'http://localhost:3100', SITES)).toBe('K7M3PQ2W');
  });

  it('ignores another origin, or none', () => {
    expect(pairingCodeFromSite(message, 'https://floatline.example', SITES)).toBeNull();
    expect(pairingCodeFromSite(message, 'http://localhost:3101', SITES)).toBeNull();
    expect(pairingCodeFromSite(message, undefined, SITES)).toBeNull();
  });

  it('ignores a wrong version, extra fields, a malformed code or another type', () => {
    const site = 'http://127.0.0.1:3100';
    expect(pairingCodeFromSite({ ...message, version: 2 }, site, SITES)).toBeNull();
    expect(pairingCodeFromSite({ ...message, token: 'x' }, site, SITES)).toBeNull();
    expect(pairingCodeFromSite({ ...message, code: 'k7m3pq2w' }, site, SITES)).toBeNull();
    expect(pairingCodeFromSite({ ...message, code: 'K7M3PQ2O' }, site, SITES)).toBeNull();
    expect(pairingCodeFromSite({ ...message, type: 'floatline/paired' }, site, SITES)).toBeNull();
    expect(pairingCodeFromSite({ ...message, expiresAt: 'soon' }, site, SITES)).toBeNull();
    expect(pairingCodeFromSite('K7M3PQ2W', site, SITES)).toBeNull();
  });

  it('answers the token’s id or the API’s reason, never the token', () => {
    expect(answerToSite({ paired: true, tokenId: '7f0c2b1e-4d5a-4c3b-9a8e-1f2d3c4b5a69' })).toEqual(
      {
        type: 'floatline/paired',
        tokenId: '7f0c2b1e-4d5a-4c3b-9a8e-1f2d3c4b5a69',
      },
    );
    expect(
      answerToSite({
        paired: false,
        reason: 'too_many_pairing_attempts',
        problem: { message: 'Too many attempts.', retry: false },
      }),
    ).toEqual({ type: 'floatline/pair-failed', reason: 'too_many_pairing_attempts' });
    expect(
      answerToSite({
        paired: false,
        reason: 'pairing_busy',
        problem: { message: 'Floatline took too long to answer.', retry: true },
      }),
    ).toEqual({ type: 'floatline/pair-failed', reason: 'pairing_busy' });
    expect(
      answerToSite({
        paired: false,
        reason: 'already_connected',
        connectedTo: 'Player One',
        problem: { message: 'Connected already.', retry: false },
      }),
    ).toEqual({ type: 'floatline/pair-failed', reason: 'already_connected' });
  });
});

describe('the site saying that something changed', () => {
  it('is heard from the site alone, and says nothing more', () => {
    const look = { type: 'floatline/look', version: 1 };
    expect(isLookFromSite(look, 'http://localhost:3100', SITES)).toBe(true);
    expect(isLookFromSite(look, 'https://evil.example', SITES)).toBe(false);
    expect(isLookFromSite(look, undefined, SITES)).toBe(false);
    expect(isLookFromSite({ ...look, version: 2 }, 'http://localhost:3100', SITES)).toBe(false);
    expect(isLookFromSite({ ...look, state: 'sold' }, 'http://localhost:3100', SITES)).toBe(false);
  });
});

describe('the site asking for an offer to be sent', () => {
  const orderId = '3b2c6f4a-91d7-4e0b-8c35-6a1f2e9d7b10';
  const send = { type: 'floatline/send-offer', version: 1, orderId };

  it('takes the sale’s id alone, from the site alone', () => {
    expect(sendOrderFromSite(send, 'http://localhost:3100', SITES)).toBe(orderId);
    expect(sendOrderFromSite(send, 'https://evil.example', SITES)).toBeNull();
    expect(sendOrderFromSite(send, undefined, SITES)).toBeNull();
    // Nothing else may ride along: not an asset, a partner or a trade link.
    expect(
      sendOrderFromSite({ ...send, assetId: '41000000025' }, 'http://localhost:3100', SITES),
    ).toBeNull();
    expect(sendOrderFromSite({ ...send, version: 2 }, 'http://localhost:3100', SITES)).toBeNull();
    expect(
      sendOrderFromSite({ ...send, orderId: 'not-an-id' }, 'http://localhost:3100', SITES),
    ).toBeNull();
  });

  it('is not the site asking whether one may be made by hand, nor the other way round', () => {
    const byHand = { ...send, type: 'floatline/by-hand' };
    expect(byHandOrderFromSite(byHand, 'http://localhost:3100', SITES)).toBe(orderId);
    expect(byHandOrderFromSite(byHand, 'https://evil.example', SITES)).toBeNull();
    expect(byHandOrderFromSite(send, 'http://localhost:3100', SITES)).toBeNull();
    expect(sendOrderFromSite(byHand, 'http://localhost:3100', SITES)).toBeNull();
  });

  it('answers with the offer’s id and what must still be done, or why not', () => {
    expect(
      sendAnswerToSite({
        state: 'sent',
        tradeOfferId: '7300000100',
        confirmation: 'mobile',
        already: false,
        report: { state: 'reported' },
      }),
    ).toEqual({ type: 'floatline/offer-sent', tradeOfferId: '7300000100', confirmation: 'mobile' });
    expect(
      sendAnswerToSite({
        state: 'not_sent',
        reason: 'steam_signed_out',
        problem: { message: 'Sign in.', retry: true },
        fallback: null,
      }),
    ).toEqual({ type: 'floatline/offer-failed', reason: 'steam_signed_out' });
    const failed = (
      reason: Parameters<typeof sendAnswerToSite>[0] extends infer O
        ? O extends { reason: infer R }
          ? R
          : never
        : never,
    ) =>
      sendAnswerToSite({
        state: 'not_sent',
        reason,
        problem: { message: '', retry: false },
        fallback: null,
      });
    expect(failed('not_paired')).toEqual({
      type: 'floatline/offer-failed',
      reason: 'not_connected',
    });
    expect(
      failed('not_to_send').type === 'floatline/offer-failed' && failed('not_to_send'),
    ).toEqual({
      type: 'floatline/offer-failed',
      reason: 'sale_not_to_send',
    });
    expect(failed('steam_would_hold')).toEqual({
      type: 'floatline/offer-failed',
      reason: 'would_be_held',
    });
    expect(failed('busy')).toEqual({ type: 'floatline/offer-failed', reason: 'already_sending' });
    // `failed` tells the seller to send it by hand; after these an offer may be out already.
    for (const reason of ['steam_unknown', 'already_sent', 'wait'] as const) {
      expect(failed(reason)).toEqual({ type: 'floatline/offer-failed', reason: 'already_sending' });
    }
    expect(failed('steam_ended')).toEqual({
      type: 'floatline/offer-failed',
      reason: 'steam_signed_out',
    });
    expect(
      sendAnswerToSite({
        state: 'not_sent',
        reason: 'steam_ended',
        problem: { message: 'x', retry: true },
        fallback: 'sent_offers',
      }),
    ).toEqual({ type: 'floatline/offer-failed', reason: 'already_sending' });
  });
});

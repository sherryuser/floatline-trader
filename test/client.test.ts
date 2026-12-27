// @vitest-environment node
/**
 * The extension's client of Floatline's API says the extension's own version with every request,
 * its pairing included, so that the seller's list of paired extensions on the site can show the
 * version the extension itself reported.
 */
import { describe, expect, it } from 'vitest';
import { createHttpApi } from '../src/api/client.ts';
import { EXTENSION_VERSION_HEADER } from '../src/contract.ts';

const API = 'https://api.floatline.test';
const TOKEN = `flxe_${'a'.repeat(43)}`;

/** A `fetch` that records each request's headers and answers 401 (nothing here reads the body). */
function recording() {
  const seen: { path: string; headers: Headers }[] = [];
  const fetchImpl = (input: string, init: RequestInit) => {
    seen.push({ path: new URL(input).pathname, headers: new Headers(init.headers) });
    return Promise.resolve(
      new Response(JSON.stringify({ error: { code: 'extension_unauthenticated', message: '' } }), {
        status: 401,
      }),
    );
  };
  return { seen, fetchImpl };
}

describe('the version the extension says', () => {
  it('rides on every request, the pairing and the token’s alike', async () => {
    const { seen, fetchImpl } = recording();
    const api = createHttpApi(API, fetchImpl, '1.4.0');
    await api.pair({ code: 'K7MX2QPA', browser: 'Chrome on Windows' });
    await api.salesToSend(TOKEN);
    await api.reportOffer(TOKEN, '0b3c3a7e-8d5d-4c4b-9a3b-2f9f8e1d2c3b', {
      tradeOfferId: '5100000001',
      partnerAccountId: 4_294_500_001,
      assetIds: ['41000000017'],
    });
    await api.reportOfferCancelled(TOKEN, '0b3c3a7e-8d5d-4c4b-9a3b-2f9f8e1d2c3b');
    await api.popup(TOKEN);
    await api.inventory(TOKEN);
    await api.salesToFollow(TOKEN);
    await api.reportObservations(TOKEN, {
      steamId: '76561202254765730',
      offers: [],
      trades: [],
    });
    await api.disconnect(TOKEN);

    expect(seen).toHaveLength(9);
    for (const request of seen) {
      expect(request.headers.get(EXTENSION_VERSION_HEADER), request.path).toBe('1.4.0');
    }
  });

  it('is left out when the client is given none, and carries nothing else of the browser', async () => {
    const { seen, fetchImpl } = recording();
    await createHttpApi(API, fetchImpl).popup(TOKEN);
    expect(seen[0]?.headers.has(EXTENSION_VERSION_HEADER)).toBe(false);
    expect([...(seen[0]?.headers.keys() ?? [])].sort()).toEqual(['accept', 'authorization']);
  });
});

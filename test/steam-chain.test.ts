// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createChain } from '../src/steam/trade-offer/chain.ts';
import type { ChainEnd } from '../src/steam/trade-offer/chain.ts';

/** Calls one of the chain's methods by name, as a script that knows only jQuery would. */
function on(promise: object, method: string, ...args: unknown[]): object {
  const own: unknown = Reflect.get(promise, method);
  if (typeof own !== 'function') throw new Error(`No ${method}`);
  const next: unknown = Reflect.apply(own, promise, args);
  if (typeof next !== 'object' || next === null) throw new Error(`${method} does not chain`);
  return next;
}

/** What each way to listen hears of a request that ends so, listened to before and after the end. */
function heardBy(
  listen: (promise: object, hear: (...args: unknown[]) => void) => void,
  end: ChainEnd,
) {
  return ['before', 'after'].map((when) => {
    const heard: unknown[][] = [];
    const chain = createChain();
    const hear = (...args: unknown[]) => {
      heard.push(args);
    };
    if (when === 'before') listen(chain.promise, hear);
    chain.settle(end, ['first', 'second']);
    // A request ends once.
    chain.settle(end === 'done' ? 'fail' : 'done', ['late']);
    if (when === 'after') listen(chain.promise, hear);
    return heard;
  });
}

describe('what Steam’s script gets for a send that waits', () => {
  const once = [[['first', 'second']], [['first', 'second']]];
  const never = [[], []];

  for (const [method, onDone, onFail] of [
    ['done', once, never],
    ['success', once, never],
    ['fail', never, once],
    ['error', never, once],
    ['always', once, once],
    ['complete', once, once],
  ] as const) {
    it(`takes .${method}(), and calls it back with what the request settled with`, () => {
      const listen = (promise: object, hear: () => void) => {
        // Chained on what the one before gives, and on a list, as jQuery takes them.
        on(on(on(promise, 'promise'), 'progress'), method, [hear]);
      };
      expect(heardBy(listen, 'done')).toEqual(onDone);
      expect(heardBy(listen, 'fail')).toEqual(onFail);
    });
  }

  it('takes .then() with one callback for each end, and hands on what they answer', () => {
    for (const method of ['then', 'pipe']) {
      for (const end of ['done', 'fail'] as const) {
        const heard: unknown[] = [];
        const chain = createChain();
        const next = on(
          chain.promise,
          method,
          (value: unknown) => ['sent', value],
          (value: unknown) => ['refused', value],
        );
        on(next, end, (value: unknown) => heard.push(value));
        chain.settle(end, ['answer']);
        expect(heard).toEqual([[end === 'done' ? 'sent' : 'refused', 'answer']]);
      }
    }
  });

  it('can be awaited, and caught', async () => {
    const [sent, refused] = [createChain(), createChain()];
    sent.settle('done', ['answer']);
    refused.settle('fail', ['error']);
    expect(await Promise.resolve(sent.promise)).toBe('answer');
    await expect(Promise.resolve(refused.promise)).rejects.toBe('error');
    const caught: unknown[] = [];
    on(refused.promise, 'catch', (value: unknown) => caught.push(value));
    expect(caught).toEqual(['error']);
  });

  it('says where it stands', () => {
    const stateOf = (promise: object): unknown => {
      const state: unknown = Reflect.get(promise, 'state');
      return typeof state === 'function' ? Reflect.apply(state, promise, []) : null;
    };
    const chain = createChain();
    expect(stateOf(chain.promise)).toBe('pending');
    chain.settle('fail', []);
    expect(stateOf(chain.promise)).toBe('rejected');
  });
});

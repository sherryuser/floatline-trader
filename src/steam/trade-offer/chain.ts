/**
 * What Steam's own script gets for a send that waits for the panel's word. Steam sends with jQuery, so
 * its page may chain on what it gets, in any of jQuery's ways, to close its dialog and to say what came
 * of the send. This takes them all, and settles once, with what the real request settled with.
 */
export type ChainEnd = 'done' | 'fail';

export interface Chain {
  /** What Steam's script is given. */
  readonly promise: object;
  /** `args`: what jQuery calls its callbacks with. */
  readonly settle: (end: ChainEnd, args: readonly unknown[]) => void;
}

export function createChain(): Chain {
  let settled: { readonly end: ChainEnd; readonly args: readonly unknown[] } | null = null;
  const waiting: (() => void)[] = [];

  /** Calls `callbacks` (each a function, or a list of them) when settled so, or now if it is. */
  function when(wanted: ChainEnd | 'either', callbacks: readonly unknown[]): object {
    const run = () => {
      if (settled === null || (wanted !== 'either' && settled.end !== wanted)) return;
      for (const callback of callbacks.flat()) {
        if (typeof callback === 'function') Reflect.apply(callback, promise, [...settled.args]);
      }
    };
    if (settled === null) waiting.push(run);
    else run();
    return promise;
  }

  /** As jQuery's: another promise, settled the same way with what the callback answered. */
  function then(done?: unknown, fail?: unknown): object {
    const next = createChain();
    const pass = (end: ChainEnd, callback: unknown) =>
      when(end, [
        (...args: unknown[]) => {
          next.settle(
            end,
            typeof callback === 'function' ? [Reflect.apply(callback, promise, args)] : args,
          );
        },
      ]);
    pass('done', done);
    pass('fail', fail);
    return next.promise;
  }

  const onDone = (...callbacks: unknown[]) => when('done', callbacks);
  const onFail = (...callbacks: unknown[]) => when('fail', callbacks);
  const always = (...callbacks: unknown[]) => when('either', callbacks);
  const promise: object = {
    done: onDone,
    fail: onFail,
    always,
    then,
    pipe: then,
    catch: (fail: unknown) => then(undefined, fail),
    // A request's own older names for the first three.
    success: onDone,
    error: onFail,
    complete: always,
    progress: () => promise,
    promise: () => promise,
    state: () => (settled === null ? 'pending' : settled.end === 'done' ? 'resolved' : 'rejected'),
  };

  return {
    promise,
    settle: (end, args) => {
      if (settled !== null) return;
      settled = { end, args };
      for (const run of waiting.splice(0)) run();
    },
  };
}

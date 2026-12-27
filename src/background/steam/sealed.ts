/**
 * What holds the seller's Steam session, closed: the access token, the session id, a raw answer
 * of Steam's, a whole exchange with it. None of it is text or an object with fields, so none can
 * slip into a message, an address, storage or a report: written out as text or as JSON it says
 * only what it is. The files that may open one are named in `test/steam-session-leak.test.ts`,
 * which fails when any other does.
 */
import { hashOf } from './hash.ts';

export class Sealed<T> {
  readonly #value: T;

  constructor(value: T) {
    this.#value = value;
  }

  reveal(): T {
    return this.#value;
  }

  /** Whether the two hold the same value, without either being opened. */
  same(other: Sealed<T>): boolean {
    return this.#value === other.#value;
  }

  toString(): string {
    return '[sealed]';
  }

  toJSON(): string {
    return '[sealed]';
  }
}

/** One value of the session: the access token or the session id. */
export type SteamSecret = Sealed<string>;

/** A short mark that tells one secret from another, and from which it cannot be had back. */
export function markOf(secret: SteamSecret): string {
  return hashOf(secret.reveal());
}

/**
 * The few shape checks the scripts on Steam's pages need, written by hand so that they carry no
 * validation library into every Steam page. Each reads a value it does not trust and answers it in
 * the expected shape, or null.
 */
export type Reader<T> = (value: unknown) => T | null;

export function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

export const text: Reader<string> = (value) => (typeof value === 'string' ? value : null);

export const finite: Reader<number> = (value) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

export const flag: Reader<boolean> = (value) => (typeof value === 'boolean' ? value : null);

export function matching(pattern: RegExp): Reader<string> {
  return (value) => (typeof value === 'string' && pattern.test(value) ? value : null);
}

export function oneOf<const T extends string>(choices: readonly T[]): Reader<T> {
  return (value) => choices.find((choice) => choice === value) ?? null;
}

/** Reads an optional-null field: `undefined` when it does not read, else the value or null. */
export function readNullable<T>(read: Reader<T>, value: unknown): T | null | undefined {
  if (value === null) return null;
  const read_ = read(value);
  return read_ === null ? undefined : read_;
}

export function listOf<T>(read: Reader<T>): Reader<T[]> {
  return (value) => {
    if (!Array.isArray(value)) return null;
    const items: T[] = [];
    for (const item of value) {
      const readItem = read(item);
      if (readItem === null) return null;
      items.push(readItem);
    }
    return items;
  };
}

export const STEAM_NUMBER = /^[1-9][0-9]{0,19}$/;

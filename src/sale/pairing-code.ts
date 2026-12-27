/**
 * A pairing code as the seller types it: eight characters from `2-9`, `A-H`, `J`, `K`, `M`, `N`
 * and `P-Z` (no 0, 1, I, L or O, which are easily misread). Lower case is taken as upper case,
 * and spaces and hyphens are dropped; any other character is refused here, before anything is
 * sent.
 */
export type TypedCode =
  { readonly ok: true; readonly code: string } | { readonly ok: false; readonly message: string };

const ALLOWED = /^[2-9A-HJKMNP-Z]*$/;

export const CODE_CHARACTERS_MESSAGE =
  'A code is 8 characters: the digits 2 to 9 and the letters A to Z without I, L and O.';

export function readTypedCode(typed: string): TypedCode {
  const code = typed.toUpperCase().replace(/[\s-]+/g, '');
  if (!ALLOWED.test(code)) return { ok: false, message: CODE_CHARACTERS_MESSAGE };
  if (code.length !== 8) {
    return { ok: false, message: `${CODE_CHARACTERS_MESSAGE} This one has ${code.length}.` };
  }
  return { ok: true, code };
}

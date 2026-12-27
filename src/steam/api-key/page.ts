/** What the warning needs of Steam's API key page: Steam's own button that revokes the key. The key itself is not read. */
const REVOKES = '/dev/revokekey';
const FORMS = ['https://steamcommunity.com', '']
  .flatMap((origin) => [`${origin}${REVOKES}`, `${origin}${REVOKES}/`])
  .map((address) => `form[action="${address}"]`)
  .join(', ');

/** Null where the page has none: no key is there, or the page is not the one we know. */
export function findRevoke(document: Document): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `:is(${FORMS}) :is(input, button)[type="submit"]:not(:disabled)`,
  );
}

/**
 * What the warning needs of Steam's API key page: Steam's own button that revokes the key, and a place where it covers nothing of
 * Steam's. The key itself is not read.
 */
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

/**
 * Puts the box over the page's content and across it, under the strip with the page's title. Never into that strip: it has a fixed
 * height, and what is put in with the title pushes it out, over Steam's own button. On a page of another shape the box goes
 * before the whole block that has the button, right under Steam's header.
 */
export function placeAbove(document: Document, host: HTMLElement): void {
  const known = document.getElementById('bodyContents_ex');
  if (known !== null) {
    known.before(host);
    return;
  }
  const header = document.querySelector('#global_header, header');
  const holdsThePage = (element: Element) =>
    element === document.body || (header !== null && element.contains(header));
  let content: Element | null = findRevoke(document) ?? document.querySelector('h2');
  while (content !== null) {
    const { parentElement: parent }: Element = content;
    if (parent === null || holdsThePage(parent)) break;
    content = parent;
  }
  if (content === null) document.body.prepend(host);
  else content.before(host);
}

/** Whether the box lies over anything a person reads or presses on Steam's page. */
export function covers(document: Document, host: HTMLElement): boolean {
  const box = host.getBoundingClientRect();
  return [
    ...document.querySelectorAll('h1, h2, h3, p, label, a, button, input:not([type="hidden"])'),
  ].some((one) => {
    const { left, right, top, bottom } = one.getBoundingClientRect();
    const meets = left < box.right && right > box.left && top < box.bottom && bottom > box.top;
    // A menu of Steam's that is not open lies there too, and nobody sees it.
    return meets && one.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  });
}

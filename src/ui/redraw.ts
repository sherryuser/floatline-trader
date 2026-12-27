/**
 * Draws a page anew under the user's hand. What changes is changed in place, and what is still the same thing stays the same
 * node: a press is a mouse down and a mouse up on one node, and a node replaced between the two takes no click. While a press
 * is under way, for a few seconds at most, nothing is drawn at all, so that nothing moves away from the pointer or under it;
 * what came meanwhile is drawn right after.
 */
import { takeHandlers } from './dom.ts';

/** What makes a thing the same one the next time it is drawn; of what is pressed, its words where it has no name. */
function nameOf(element: Element): string {
  const named = element.getAttribute('data-testid') ?? element.getAttribute('data-order');
  if (named !== null) return named;
  const pressed = element.matches('button, a, summary, input, [role="switch"]');
  return pressed ? (element.getAttribute('aria-label') ?? element.textContent) : '';
}

function isSame(before: Node, next: Node): boolean {
  if (before instanceof Element && next instanceof Element) {
    return (
      before.nodeName === next.nodeName &&
      before.className === next.className &&
      nameOf(before) === nameOf(next)
    );
  }
  return before.nodeType === Node.TEXT_NODE && next.nodeType === Node.TEXT_NODE;
}

/** What the user did to a node, and no drawing says: a part they opened stays open. */
const THE_USERS = new Set(['DETAILS open']);

function renewAttributes(before: Element, next: Element): void {
  for (const { name, value } of next.attributes) {
    if (before.getAttribute(name) !== value) before.setAttribute(name, value);
  }
  for (const { name } of [...before.attributes]) {
    if (!next.hasAttribute(name) && !THE_USERS.has(`${before.nodeName} ${name}`)) {
      before.removeAttribute(name);
    }
  }
}

/** Makes `before` what `next` is, and keeps every node in it that is still the same thing. */
export function renew(before: Element, next: Element): void {
  renewAttributes(before, next);
  takeHandlers(before, next);
  const spare = new Set<ChildNode>(before.childNodes);
  const wanted = [...next.childNodes].map((child) => {
    const same = [...spare].find((one) => isSame(one, child));
    if (same !== undefined) spare.delete(same);
    return { child, same };
  });
  for (const gone of spare) gone.remove();
  let at = before.firstChild;
  for (const { child, same } of wanted) {
    if (same === undefined) {
      before.insertBefore(child, at);
      continue;
    }
    if (same === at) at = same.nextSibling;
    else before.insertBefore(same, at);
    if (same instanceof Element && child instanceof Element) renew(same, child);
    else if (same.textContent !== child.textContent) same.textContent = child.textContent;
  }
}

/** How long after the button is let go a click may still come: from a finger it is not sent with the letting go. */
const CLICK_COMES_WITHIN_MS = 100;
/** No press is taken to last longer: a script of Steam's page can keep its end to itself, and the panel would stay as it was. */
const PRESS_LASTS_AT_MOST_MS = 5_000;

export interface Stage {
  /** Draws what `make` gives, now or once the press under way has ended. Asked twice meanwhile, the last one counts. */
  readonly draw: (make: () => Element) => void;
  /** Whether a press is under way. */
  readonly isPressed: () => boolean;
}

/** The one place in `mount` that is drawn anew. */
export function createStage(mount: Element): Stage {
  let drawn: Element | null = null;
  let waiting: (() => Element) | null = null;
  let pressed = false;
  let ending: ReturnType<typeof setTimeout> | undefined;

  function show(make: () => Element): void {
    const next = make();
    if (drawn?.parentNode === mount && isSame(drawn, next)) {
      renew(drawn, next);
      return;
    }
    mount.replaceChildren(next);
    drawn = next;
  }

  function end(afterMs: number): void {
    clearTimeout(ending);
    ending = setTimeout(() => {
      pressed = false;
      const make = waiting;
      waiting = null;
      if (make !== null) show(make);
    }, afterMs);
  }

  const begin = (event: Event) => {
    // A script of the page cannot begin a press; and only the first button presses.
    if (!event.isTrusted || (event instanceof MouseEvent && event.button !== 0)) return;
    pressed = true;
    end(PRESS_LASTS_AT_MOST_MS);
  };
  const letGo = (afterMs: number) => (event: Event) => {
    if (pressed && event.isTrusted) end(afterMs);
  };
  const onSpace = (act: (event: Event) => void) => (event: Event) => {
    if (event instanceof KeyboardEvent && event.key === ' ') act(event);
  };
  mount.addEventListener('pointerdown', begin, true);
  mount.addEventListener('keydown', onSpace(begin), true);
  mount.addEventListener('click', letGo(0));
  const page = mount.ownerDocument.defaultView;
  // Wherever it is let go, and where the browser takes the press for something else.
  for (const name of ['pointerup', 'pointercancel', 'contextmenu'] as const) {
    page?.addEventListener(name, letGo(CLICK_COMES_WITHIN_MS), true);
  }
  page?.addEventListener('keyup', onSpace(letGo(CLICK_COMES_WITHIN_MS)), true);
  // The window's own, and not one of an element in it that the press took the focus from.
  page?.addEventListener('blur', (event) => {
    if (event.target === page) letGo(0)(event);
  });

  return {
    draw(make) {
      if (pressed) waiting = make;
      else show(make);
    },
    isPressed: () => pressed,
  };
}

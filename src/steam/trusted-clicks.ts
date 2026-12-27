/**
 * What the extension reports must follow what its own world saw the seller do. Any script in
 * Steam's page can post the messages the agent posts, so a "sent" or "cancelled" from the page
 * counts only after a click the browser itself marks as the user's (`isTrusted`, which no page
 * script can fake), seen from the extension's own world, on the very button that does it: the
 * panel's own, or Steam's own element, held by reference from when the panel was mounted. One
 * click allows one report; for an offer, one send, and the one report that ends it.
 *
 * The limit, which no gate can close because both answers come through the page's world: a
 * script in Steam's page that rides the seller's real click on that button and answers before
 * Steam does can make one false report per real click. Floatline treats every report as a claim,
 * and pays or releases money only on what its server itself reads on Steam.
 */
export interface ClickGate {
  /** A trusted click on the very button just happened. */
  record(): void;
  /** Whether one happened since the last report; true at most once per click. */
  take(): boolean;
}

export function createClickGate(): ClickGate {
  let clicked = false;
  return {
    record() {
      clicked = true;
    },
    take() {
      const allowed = clicked;
      clicked = false;
      return allowed;
    },
  };
}

/**
 * Steam's own element as it was when the panel mounted: the node itself, where it sat, and the
 * attribute Steam's handler is on (`onclick` on Make Offer, `href` on a cancel link).
 */
export interface SteamButton {
  readonly element: Element;
  readonly parent: Node | null;
  readonly tagName: string;
  readonly handler: string;
  readonly handlerValue: string | null;
}

export function holdSteamButton(element: Element, handler: string): SteamButton {
  return {
    element,
    parent: element.parentNode,
    tagName: element.tagName,
    handler,
    handlerValue: element.getAttribute(handler),
  };
}

/**
 * Whether a click on `target` is a click on that very button, still as Steam made it: the same
 * node (or inside it), still in the document, under the same parent, with the same handler. An id
 * moved onto another element, a button moved or wrapped, or a handler changed, does not count.
 */
export function isClickOn(button: SteamButton, target: EventTarget | null): boolean {
  const { element } = button;
  if (!(target instanceof Node)) return false;
  return (
    element.contains(target) &&
    element.isConnected &&
    element.parentNode === button.parent &&
    element.tagName === button.tagName &&
    element.getAttribute(button.handler) === button.handlerValue
  );
}

/** Calls `onClick` for each click the user makes on that very button. */
export function watchTrustedClicks(target: Window, button: SteamButton, onClick: () => void): void {
  // Capture, from the extension's world: the page cannot stop it before it is seen.
  target.addEventListener(
    'click',
    (event) => {
      if (event.isTrusted && isClickOn(button, event.target)) onClick();
    },
    true,
  );
}

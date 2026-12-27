/**
 * A small way to build the extension's elements. Text is always set as text, never as HTML, so
 * nothing the API or a Steam page says can become markup.
 */
export type Child = Node | string | null | false;

/**
 * What an element does. A drawing that takes the place of an earlier one gives its handlers to the elements that stay
 * (`redraw.ts`), so a handler finds its element in the event, never in a variable of the drawing.
 */
type Handlers = Readonly<
  Partial<Record<'click' | 'input' | 'submit' | 'change' | 'keydown', (event: Event) => void>>
>;

export interface Props {
  readonly class?: string;
  readonly style?: Readonly<Record<string, string>>;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly on?: Handlers;
}

const handlersOf = new WeakMap<Element, Handlers>();

function handle(event: Event): void {
  const element = event.currentTarget;
  if (!(element instanceof Element)) return;
  const handler = Object.entries(handlersOf.get(element) ?? {}).find(
    ([name]) => name === event.type,
  );
  handler?.[1](event);
}

function setHandlers(element: Element, handlers: Handlers): void {
  handlersOf.set(element, handlers);
  // The same listener for all, which the element takes once for each name however often it is added.
  for (const name of Object.keys(handlers)) element.addEventListener(name, handle);
}

/** `element` does from now on what `next` was drawn to do, and nothing else. */
export function takeHandlers(element: Element, next: Element): void {
  setHandlers(element, handlersOf.get(next) ?? {});
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: readonly Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (props.class !== undefined) element.className = props.class;
  for (const [name, value] of Object.entries(props.style ?? {}))
    element.style.setProperty(name, value);
  for (const [name, value] of Object.entries(props.attrs ?? {})) element.setAttribute(name, value);
  if (props.on !== undefined) setHandlers(element, props.on);
  for (const child of children) {
    if (child === null || child === false) continue;
    element.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return element;
}

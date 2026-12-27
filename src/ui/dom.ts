/**
 * A small way to build the extension's elements. Text is always set as text, never as HTML, so
 * nothing the API or a Steam page says can become markup.
 */
export type Child = Node | string | null | false;

export interface Props {
  readonly class?: string;
  readonly style?: Readonly<Record<string, string>>;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly on?: Readonly<
    Partial<Record<'click' | 'input' | 'submit' | 'change' | 'keydown', (event: Event) => void>>
  >;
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
  for (const [name, handler] of Object.entries(props.on ?? {}))
    element.addEventListener(name, handler);
  for (const child of children) {
    if (child === null || child === false) continue;
    element.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return element;
}

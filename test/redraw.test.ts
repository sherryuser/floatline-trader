/** Pages drawn anew under the user's hand (`src/ui/redraw.ts`). A press held through a redraw is in `e2e/pressing.spec.ts`. */
import { beforeEach, describe, expect, it } from 'vitest';
import { h } from '../src/ui/dom.ts';
import { createStage } from '../src/ui/redraw.ts';

let mount: HTMLElement;

beforeEach(() => {
  mount = h('div');
  document.body.replaceChildren(mount);
});

const button = (name: string, words: string, click: () => void = () => undefined) =>
  h('button', { attrs: { type: 'button', 'data-testid': name }, on: { click } }, words);

function named(name: string): HTMLElement {
  const element = mount.querySelector<HTMLElement>(`[data-testid="${name}"]`);
  if (element === null) throw new Error(`There is no ${name}`);
  return element;
}

describe('a page drawn anew', () => {
  it('keeps each thing to press, with its new words, through what comes and goes around it', () => {
    const { draw } = createStage(mount);
    draw(() => h('section', {}, h('p', {}, 'One'), h('div', {}, button('send', 'Send'))));
    const send = named('send');
    draw(() =>
      h(
        'section',
        { attrs: { 'data-stage': 'two' } },
        h('strong', {}, 'New above it'),
        h('p', {}, 'Two'),
        h('div', {}, button('other', 'Another'), button('send', 'Sending')),
      ),
    );
    expect(named('send')).toBe(send);
    expect(mount.textContent).toBe('New above itTwoAnotherSending');
    expect(mount.firstElementChild?.getAttribute('data-stage')).toBe('two');
    draw(() => h('section', {}, h('div', {}, button('send', 'Send'))));
    expect(named('send')).toBe(send);
    expect(mount.innerHTML).toBe(
      '<section><div><button type="button" data-testid="send">Send</button></div></section>',
    );
  });

  it('does what it was last drawn to do, once', () => {
    const { draw } = createStage(mount);
    const done: string[] = [];
    for (const drawing of ['first', 'second', 'third']) {
      draw(() =>
        h(
          'div',
          {},
          button('send', 'Send', () => done.push(drawing)),
        ),
      );
    }
    named('send').click();
    expect(done).toEqual(['third']);
    // One that is there still, with nothing to do now, does nothing.
    draw(() => h('div', {}, h('button', { attrs: { 'data-testid': 'send' } }, 'Send')));
    named('send').click();
    expect(done).toEqual(['third']);
  });

  it('never makes one thing to press out of another', () => {
    const { draw } = createStage(mount);
    draw(() => h('div', {}, h('button', {}, 'Send now')));
    const send = mount.querySelector('button');
    draw(() => h('div', {}, h('button', {}, 'Cancel offer')));
    expect(mount.querySelector('button')).not.toBe(send);
  });

  it('keeps rows that change places, and what the user typed, opened and has the focus in', () => {
    const { draw } = createStage(mount);
    const row = (id: string) => h('li', { attrs: { 'data-order': id } }, button(`open-${id}`, id));
    const page = (...rows: string[]) => {
      const field = h('input', { attrs: { 'aria-label': 'Code' } });
      return h('div', {}, h('ul', {}, ...rows.map(row)), h('details', {}, field));
    };
    draw(() => page('a', 'b', 'c'));
    const before = ['a', 'b', 'c'].map((id) => named(`open-${id}`));
    const [field, details] = [mount.querySelector('input'), mount.querySelector('details')];
    if (field === null || details === null) throw new Error('nothing was drawn');
    details.open = true;
    field.value = 'K7M3';
    field.focus();
    draw(() => page('c', 'a', 'b'));
    expect(['a', 'b', 'c'].map((id) => named(`open-${id}`))).toEqual(before);
    expect(mount.querySelector('ul')?.textContent).toBe('cab');
    expect([mount.querySelector('input'), field.value, details.open]).toEqual([
      field,
      'K7M3',
      true,
    ]);
    expect(document.activeElement).toBe(field);
  });
});

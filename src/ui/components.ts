/** Pieces the popup, the welcome page and the panels on Steam's pages share. */
import { h } from './dom.ts';
import type { Child } from './dom.ts';
import { floatPosition, formatCountdown, formatHoursLeft, formatSpan } from './format.ts';

/** The first three are for every page (`extension.css`); the rest for the extension's own (`page-icons.css`). */
export type Icon =
  | 'check'
  | 'shield'
  | 'danger'
  | 'settings'
  | 'plane'
  | 'sell'
  | 'lock'
  | 'phone'
  | 'clock'
  | 'refresh'
  | 'widget';

export function icon(name: Icon, size = 12): HTMLElement {
  return h('span', {
    class: 'ext-icon',
    attrs: { 'data-icon': name, 'aria-hidden': 'true' },
    style: { width: `${size}px`, height: `${size}px` },
  });
}

/** Floatline's mark, in its drawing for under 40 pixels. */
export function logo(size: number): HTMLElement {
  return h('span', {
    class: 'ext-mark',
    attrs: { 'aria-hidden': 'true' },
    style: { width: `${size}px`, height: `${size}px` },
  });
}

export type ChipTone = 'neutral' | 'mint' | 'gold' | 'muted' | 'coral' | 'violet';

export function chip(tone: ChipTone, ...children: readonly Child[]): HTMLElement {
  return h('span', { class: 'ext-chip', attrs: { 'data-tone': tone } }, ...children);
}

export function dot(): HTMLElement {
  return h('span', { class: 'ext-dot', attrs: { 'aria-hidden': 'true' } });
}

export function wearBar(float: number, size: 'normal' | 'small' = 'normal'): HTMLElement {
  return h(
    'div',
    { class: 'ext-wearbar', attrs: { 'data-size': size, 'aria-hidden': 'true' } },
    h('span'),
    h('span'),
    h('span'),
    h('span'),
    h('span'),
    h('i', { style: { left: floatPosition(float) } }),
  );
}

export function switchControl(
  label: string,
  checked: boolean,
  onChange: ((checked: boolean) => void) | null,
): HTMLButtonElement {
  const attrs = {
    ...{ type: 'button', role: 'switch', 'aria-checked': String(checked), 'aria-label': label },
    ...(onChange === null ? { disabled: '' } : {}),
  };
  if (onChange === null) return h('button', { class: 'ext-switch', attrs });
  const click = ({ currentTarget }: Event) => {
    if (!(currentTarget instanceof Element)) return;
    const next = currentTarget.getAttribute('aria-checked') !== 'true';
    currentTarget.setAttribute('aria-checked', String(next));
    onChange(next);
  };
  return h('button', { class: 'ext-switch', attrs, on: { click } });
}

/** What is left until then, kept current by `tickCountdowns`: to the second, or "11:42" for a row. */
export function countdown(
  until: string,
  now: Date,
  form: 'clock' | 'short' = 'clock',
): HTMLElement {
  const at = new Date(until);
  return h(
    'span',
    { class: 'ext-countdown', attrs: { 'data-countdown': until, 'data-form': form } },
    form === 'clock' ? formatCountdown(at, now) : formatHoursLeft(at, now),
  );
}

/** How long it is since then ("8 s"), kept current too. */
export function elapsed(since: Date, now: Date): HTMLElement {
  const attrs = { 'data-elapsed': since.toISOString() };
  return h('span', { class: 'ext-countdown', attrs }, formatSpan(since, now));
}

/** What is typed into the one field of the form that was sent. */
export function typedInto({ currentTarget }: Event): string {
  const field =
    currentTarget instanceof HTMLFormElement ? currentTarget.querySelector('input') : null;
  return field?.value ?? '';
}

/** Keeps every countdown (`data-countdown` holding the deadline) and every `elapsed` current. */
export function tickCountdowns(root: ParentNode, now: Date): void {
  for (const element of root.querySelectorAll<HTMLElement>('[data-countdown], [data-elapsed]')) {
    const { countdown: until, elapsed: since, form } = element.dataset;
    if (until !== undefined) {
      const left = form === 'short' ? formatHoursLeft : formatCountdown;
      element.textContent = left(new Date(until), now);
    } else if (since !== undefined) {
      element.textContent = formatSpan(new Date(since), now);
    }
  }
}

/**
 * Asked before a typed code replaces the extension's current connection: the seller sees whose
 * sales it is connected to, and only their own press replaces it.
 */
export function replacePrompt(
  connectedTo: string | null,
  onReplace: () => void,
  onKeep: () => void,
): HTMLElement {
  return h(
    'div',
    { class: 'ext-replace', attrs: { role: 'alertdialog', 'data-testid': 'replace-prompt' } },
    h(
      'p',
      { class: 'ext-replace-text' },
      connectedTo === null
        ? 'Replace the connection to your current Floatline account?'
        : `Replace the connection to ${connectedTo}?`,
    ),
    h(
      'div',
      { class: 'ext-replace-actions' },
      h(
        'button',
        { class: 'ext-button', attrs: { type: 'button' }, on: { click: onReplace } },
        'Replace',
      ),
      h(
        'button',
        {
          class: 'ext-button',
          attrs: { type: 'button', 'data-kind': 'ghost' },
          on: { click: onKeep },
        },
        'Keep it',
      ),
    ),
  );
}

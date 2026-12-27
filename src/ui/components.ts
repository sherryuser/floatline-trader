/** Pieces the popup, the welcome page and the panels on Steam's pages share. */
import { h } from './dom.ts';
import type { Child } from './dom.ts';
import { floatPosition, formatCountdown } from './format.ts';

export type Icon = 'check' | 'shield' | 'danger' | 'star' | 'eye' | 'bolt';

export function icon(name: Icon, size = 12): HTMLElement {
  return h('span', {
    class: 'ext-icon',
    attrs: { 'data-icon': name, 'aria-hidden': 'true' },
    style: { width: `${size}px`, height: `${size}px` },
  });
}

export function medallion(size: number, radius: number): HTMLElement {
  return h('span', {
    class: 'ext-medallion',
    attrs: { 'aria-hidden': 'true' },
    style: { width: `${size}px`, height: `${size}px`, 'border-radius': `${radius}px` },
  });
}

export type ChipTone = 'neutral' | 'mint' | 'gold' | 'muted' | 'coral';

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
  const button = h('button', {
    class: 'ext-switch',
    attrs: { type: 'button', role: 'switch', 'aria-checked': String(checked), 'aria-label': label },
  });
  if (onChange === null) {
    button.disabled = true;
    return button;
  }
  button.addEventListener('click', () => {
    const next = button.getAttribute('aria-checked') !== 'true';
    button.setAttribute('aria-checked', String(next));
    onChange(next);
  });
  return button;
}

/** Keeps every countdown (`data-countdown` holding the deadline) current. */
export function tickCountdowns(root: ParentNode, now: Date): void {
  for (const element of root.querySelectorAll<HTMLElement>('[data-countdown]')) {
    const until = element.dataset.countdown;
    if (until !== undefined) element.textContent = formatCountdown(new Date(until), now);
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

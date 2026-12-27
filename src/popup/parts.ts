/** The pieces the popup's views share. */
import type { Rarity, SellerSale } from '../contract.ts';
import type { Fallback } from '../messages.ts';
import { chip, dot, elapsed, icon, logo } from '../ui/components.ts';
import type { ChipTone, Icon } from '../ui/components.ts';
import { h } from '../ui/dom.ts';
import type { Child } from '../ui/dom.ts';
import type { Drawing, PopupActions } from './types.ts';

export const VERSION = '1.0.0';

const RARITY_VARIABLES: Readonly<Record<Rarity, string>> = {
  consumer: 'var(--fl-rarity-consumer)',
  industrial: 'var(--fl-rarity-industrial)',
  milspec: 'var(--fl-rarity-milspec)',
  restricted: 'var(--fl-rarity-restricted)',
  classified: 'var(--fl-rarity-classified)',
  covert: 'var(--fl-rarity-covert)',
  extraordinary: 'var(--fl-rarity-extraordinary)',
};

function rarityColor(rarity: Rarity | null): string {
  return rarity === null ? 'var(--fl-sand-dim)' : RARITY_VARIABLES[rarity];
}

export interface Status {
  readonly tone: ChipTone;
  readonly label: string;
}

function square(label: string, testId: string, onClick: () => void, ...inside: Child[]) {
  return h(
    'button',
    {
      class: 'popup-square',
      attrs: { type: 'button', 'aria-label': label, 'data-testid': testId },
      on: { click: onClick },
    },
    ...inside,
  );
}

/** Back to the seller's sales, from the settings and from one sale. */
function back(actions: PopupActions, testId: string): HTMLElement {
  return square(
    'Back to your sales',
    testId,
    () => {
      actions.showView('overview');
    },
    '‹',
  );
}

export function header(
  { tone, label }: Status,
  actions: PopupActions,
  { inSale, wrong }: { readonly inSale: boolean; readonly wrong: boolean },
): HTMLElement {
  return h(
    'header',
    { class: 'popup-header', attrs: { 'data-wrong': String(wrong) } },
    inSale ? back(actions, 'back') : null,
    logo(22),
    h('span', { class: 'popup-word' }, 'Floatline'),
    h(
      'span',
      { class: 'popup-status' },
      chip(tone, dot(), label),
      square(
        'Settings',
        'settings-toggle',
        () => {
          actions.showView('settings');
        },
        icon('settings', 16),
      ),
    ),
  );
}

export function settingsHeader(actions: PopupActions): HTMLElement {
  return h(
    'header',
    { class: 'popup-header popup-header-settings' },
    back(actions, 'settings-toggle'),
    h('h1', { class: 'popup-header-title' }, 'Settings'),
    h('span', { class: 'popup-status' }, chip('neutral', VERSION)),
  );
}

/** The line at the foot of every view that shows the seller's sales. */
export function footer(
  tone: 'mint' | 'coral' | 'gold',
  { actions }: Drawing,
  ...words: readonly Child[]
): HTMLElement {
  return h(
    'footer',
    { class: 'popup-footer' },
    h('span', { class: 'popup-footer-dot', attrs: { 'data-tone': tone, 'aria-hidden': 'true' } }),
    h('span', {}, ...words),
    h(
      'button',
      {
        class: 'popup-text-button popup-footer-link',
        attrs: { type: 'button', 'data-tone': 'gold' },
        on: { click: actions.openSite },
      },
      'Open Floatline ↗',
    ),
  );
}

export function checkedAgo({ checkedAt, now }: Drawing): readonly Child[] {
  return [elapsed(checkedAt, now), ' ago'];
}

export function lockLine(...words: readonly Child[]): HTMLElement {
  return h('footer', { class: 'popup-footer' }, icon('lock', 13), h('span', {}, ...words));
}

export function eyebrow(text: string): HTMLElement {
  return h('h2', { class: 'popup-eyebrow' }, text);
}

export function button(
  kind: 'gold' | 'outline' | 'small' | 'small-gold',
  label: Child,
  onClick: () => void,
  { testId, disabled = false }: { readonly testId?: string; readonly disabled?: boolean } = {},
): HTMLButtonElement {
  const element = h(
    'button',
    {
      class: kind === 'gold' || kind === 'outline' ? 'ext-button' : 'popup-small-button',
      attrs: {
        type: 'button',
        'data-kind': kind,
        ...(testId === undefined ? {} : { 'data-testid': testId }),
      },
      on: { click: onClick },
    },
    label,
  );
  element.disabled = disabled;
  return element;
}

export function textButton(label: string, onClick: () => void, tone = 'sand'): HTMLElement {
  return h(
    'button',
    {
      class: 'popup-text-button',
      attrs: { type: 'button', 'data-tone': tone },
      on: { click: onClick },
    },
    label,
  );
}

/** Where the extension could not do it itself: Steam's own page. */
export function fallbackButton(
  orderId: string,
  to: Exclude<Fallback, null>,
  actions: PopupActions,
): HTMLElement {
  return button(
    'small',
    to === 'trade_offer_page' ? 'Open in Steam' : 'Open offers',
    () => {
      if (to === 'trade_offer_page') actions.openSale(orderId);
      else actions.openSentOffers();
    },
    { testId: `fallback-${orderId}` },
  );
}

/** The seller's Steam picture, or the first two letters of their name. */
export function avatar(size: number, name: string | null, url: string | null): HTMLElement {
  const style = { width: `${String(size)}px`, height: `${String(size)}px` };
  return url === null
    ? h(
        'span',
        { class: 'popup-avatar', style, attrs: { 'aria-hidden': 'true' } },
        (name ?? '').slice(0, 2).toUpperCase(),
      )
    : h('img', { class: 'popup-avatar', style, attrs: { src: url, alt: '' } });
}

export function picture(sale: SellerSale, className: string): HTMLElement {
  return h(
    'span',
    { class: className, style: { '--ext-rarity': rarityColor(sale.item.rarity) } },
    h('img', { attrs: { src: sale.item.imageUrl, alt: '' } }),
  );
}

export function iconTile(name: Icon, size: number): HTMLElement {
  return h('span', { class: 'popup-icon-tile' }, icon(name, size));
}

/** What the design draws and nothing is behind yet. */
export function soon(): HTMLElement {
  return chip('muted', 'Soon');
}

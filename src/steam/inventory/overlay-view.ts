/**
 * What the overlay draws on the seller's own Steam inventory, from Floatline's last read of it:
 * on each copy its float, its price here (its listing's, or what the List page would suggest) and
 * a Listed or Sold tag; above the grid the value of what has a price, and how old the read is; and
 * beside it a panel for the copy the seller clicks. Nothing is drawn where the API has no answer.
 */
import type { ExtensionInventoryCopy, ExtensionInventoryResponse, Money } from '../../contract.ts';
import type { InventoryOverlayState } from '../../messages.ts';
import { medallion, wearBar } from '../../ui/components.ts';
import { h } from '../../ui/dom.ts';
import { formatAgo, formatFloat, formatMoney, nameParts, sumMoney } from '../../ui/format.ts';
import { SITE_PATHS, siteUrl } from '../../site-paths.ts';

/** The price the overlay shows for a copy: its listing's, or the suggested one, or none. */
export function shownPrice(copy: ExtensionInventoryCopy): Money | null {
  switch (copy.here.state) {
    case 'listed':
      return copy.here.price;
    case 'held':
    case 'not_listed':
      return copy.suggested;
  }
}

export function tileTag(copy: ExtensionInventoryCopy): 'LISTED' | 'SOLD' | null {
  switch (copy.here.state) {
    case 'listed':
      return 'LISTED';
    case 'held':
      return 'SOLD';
    case 'not_listed':
      return null;
  }
}

/** The footer and tag added to one of Steam's tiles. */
export function renderTileDecoration(copy: ExtensionInventoryCopy): HTMLElement {
  const price = shownPrice(copy);
  const tag = tileTag(copy);
  return h(
    'div',
    { class: 'floatline-tile', attrs: { 'data-floatline-asset': copy.assetId } },
    tag === null
      ? null
      : h('span', { class: 'floatline-tile-tag', attrs: { 'data-tag': tag } }, tag),
    copy.float === null && price === null
      ? null
      : h(
          'div',
          { class: 'floatline-tile-foot' },
          h(
            'div',
            { class: 'floatline-tile-line' },
            h(
              'span',
              { class: 'floatline-tile-float' },
              copy.float === null ? '' : formatFloat(copy.float, 4),
            ),
            h('span', { class: 'floatline-tile-price' }, price === null ? '' : formatMoney(price)),
          ),
          copy.float === null ? null : wearBar(copy.float, 'small'),
        ),
  );
}

/** Above the grid: the value of what has a price, the read's age, or why there is nothing. */
export function renderInventoryBar(state: InventoryOverlayState, now: Date): HTMLElement | null {
  switch (state.state) {
    case 'off':
      return null;
    case 'not_paired':
      return bar(
        h(
          'span',
          { class: 'bar-text' },
          'Floatline: pair the extension to see float and price here.',
        ),
      );
    case 'problem':
      return bar(h('span', { class: 'bar-text' }, `Floatline: ${state.problem.message}`));
    case 'answered':
      return answeredBar(state.inventory, now);
  }
}

function bar(...children: HTMLElement[]): HTMLElement {
  return h('div', { class: 'bar' }, medallion(18, 5), ...children);
}

function answeredBar(inventory: ExtensionInventoryResponse, now: Date): HTMLElement {
  switch (inventory.state) {
    case 'not_read':
      return bar(
        h(
          'span',
          { class: 'bar-text' },
          'Floatline has not read your inventory yet. Open Sell on Floatline to read it.',
        ),
      );
    case 'private':
      return bar(
        h(
          'span',
          { class: 'bar-text' },
          `Floatline could not read your inventory ${formatAgo(new Date(inventory.checkedAt), now)}: Steam says it is private.`,
        ),
      );
    case 'steam_unavailable':
      return bar(
        h(
          'span',
          { class: 'bar-text' },
          `Floatline could not read your inventory ${formatAgo(new Date(inventory.checkedAt), now)}: Steam did not answer.`,
        ),
      );
    case 'read': {
      const prices = inventory.copies.flatMap((copy) => {
        const price = shownPrice(copy);
        return price === null ? [] : [price];
      });
      const total = sumMoney(prices);
      const unpriced = inventory.copies.length - prices.length;
      const notes = [
        `read by Floatline ${formatAgo(new Date(inventory.checkedAt), now)}`,
        unpriced > 0 ? `${unpriced} ${unpriced === 1 ? 'item' : 'items'} without a price` : null,
        inventory.extent === 'cut_short' ? 'too large to read whole' : null,
      ].filter((note): note is string => note !== null);
      return bar(
        h(
          'span',
          { class: 'bar-value' },
          'Inventory value ',
          h(
            'span',
            { class: 'bar-amount ext-gold-text', attrs: { 'data-testid': 'inventory-value' } },
            total === null ? '—' : formatMoney(total),
          ),
        ),
        h('span', { class: 'bar-note' }, notes.join(' · ')),
      );
    }
  }
}

export interface SelectedTile {
  readonly copy: ExtensionInventoryCopy;
  readonly imageUrl: string | null;
  readonly rarityColor: string | null;
}

/** The panel for the copy the seller clicked. */
export function renderSidePanel(selected: SelectedTile, siteOrigin: string): HTMLElement {
  const { copy } = selected;
  const parts = nameParts(copy.marketHashName);
  const sub = [parts.weapon, parts.wearName]
    .filter((part): part is string => part !== null)
    .join(' · ');
  const color = selected.rarityColor ?? 'var(--fl-sand-dim)';
  const listUrl = siteUrl(siteOrigin, SITE_PATHS.list);
  let primary: HTMLElement;
  switch (copy.here.state) {
    case 'listed':
      primary = h(
        'a',
        { class: 'ext-button', attrs: { href: listUrl, target: '_blank', rel: 'noreferrer' } },
        `Listed on Floatline · ${formatMoney(copy.here.price)}`,
      );
      break;
    case 'held':
      primary = h(
        'a',
        { class: 'ext-button', attrs: { href: listUrl, target: '_blank', rel: 'noreferrer' } },
        'Sold on Floatline: send the offer',
      );
      break;
    case 'not_listed':
      primary = h(
        'a',
        { class: 'ext-button', attrs: { href: listUrl, target: '_blank', rel: 'noreferrer' } },
        copy.suggested === null
          ? 'List on Floatline'
          : `List on Floatline · ${formatMoney(copy.suggested)}`,
      );
      break;
  }
  return h(
    'aside',
    {
      class: 'side',
      attrs: { 'aria-label': 'Floatline, selected item', 'data-asset': copy.assetId },
    },
    h(
      'div',
      { class: 'side-head' },
      medallion(20, 6),
      h('span', { class: 'side-wordmark' }, 'FLOATLINE'),
      h('span', { class: 'side-head-note' }, 'selected item'),
    ),
    h(
      'div',
      { class: 'side-names' },
      h('div', { class: 'side-title' }, parts.skin),
      sub === '' ? null : h('div', { class: 'side-sub' }, sub),
    ),
    h(
      'div',
      { class: 'side-art', style: { '--ext-rarity': color } },
      selected.imageUrl === null ? null : h('img', { attrs: { src: selected.imageUrl, alt: '' } }),
      h('span', { class: 'ext-rarity-corner' }),
    ),
    h(
      'div',
      { class: 'side-body' },
      copy.float === null ? null : wearBar(copy.float),
      copy.float === null
        ? null
        : h('div', { class: 'side-float' }, h('span', {}, formatFloat(copy.float, 6))),
      h(
        'div',
        { class: 'side-figures' },
        h(
          'div',
          { class: 'side-figure' },
          h('div', { class: 'ext-eyebrow' }, 'Lowest listing'),
          h(
            'div',
            { class: 'side-figure-value' },
            copy.lowestHere === null ? '—' : formatMoney(copy.lowestHere),
          ),
        ),
        h(
          'div',
          { class: 'side-figure' },
          h('div', { class: 'ext-eyebrow' }, 'Suggested'),
          h(
            'div',
            { class: 'side-figure-suggested ext-gold-text' },
            copy.suggested === null ? '—' : formatMoney(copy.suggested),
          ),
        ),
      ),
      primary,
      h(
        'a',
        {
          class: 'ext-button',
          attrs: {
            'data-kind': 'ghost',
            href: siteUrl(siteOrigin, SITE_PATHS.instantSell),
            target: '_blank',
            rel: 'noreferrer',
          },
        },
        'Sell instantly',
      ),
    ),
  );
}

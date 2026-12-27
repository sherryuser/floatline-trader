/**
 * What the overlay draws on the seller's own Steam inventory, from Floatline's last read of it:
 * on each copy its float, its price here (its listing's, or what the List page would suggest) and
 * a Listed or Sold tag; above the grid the value of what has a price, and how old the read is; and
 * beside it a panel for the copy the seller clicks. Nothing is drawn where the API has no answer.
 * The page is Steam's, so all of it is small and quiet.
 */
import type { ExtensionInventoryCopy, ExtensionInventoryResponse, Money } from '../../contract.ts';
import type { InventoryOverlayState } from '../../messages.ts';
import { logo, wearBar } from '../../ui/components.ts';
import { h } from '../../ui/dom.ts';
import type { Child } from '../../ui/dom.ts';
import {
  formatAgo,
  formatFloat,
  formatMoney,
  formatMoneyShort,
  nameParts,
  sumMoney,
} from '../../ui/format.ts';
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

const TAGS = { LISTED: 'Listed', SOLD: 'Sold' } as const;

/** What is added to one of Steam's tiles: a tag, and at its foot the float and the price. */
export function renderTileDecoration(copy: ExtensionInventoryCopy): HTMLElement {
  const price = shownPrice(copy);
  const tag = tileTag(copy);
  const { wear } = nameParts(copy.marketHashName);
  return h(
    'div',
    { class: 'floatline-tile', attrs: { 'data-floatline-asset': copy.assetId } },
    tag === null
      ? null
      : h(
          'span',
          { class: 'floatline-tile-tag', attrs: { 'data-tag': tag.toLowerCase() } },
          TAGS[tag],
        ),
    copy.float === null && price === null
      ? null
      : h(
          'div',
          { class: 'floatline-tile-foot' },
          copy.float === null
            ? h('span')
            : h(
                'span',
                {
                  class: 'floatline-tile-float',
                  attrs: wear === null ? {} : { 'data-wear': wear },
                },
                formatFloat(copy.float, 4),
              ),
          price === null
            ? null
            : h(
                'span',
                {
                  class: 'floatline-tile-price',
                  attrs: { 'data-asked': String(copy.here.state === 'listed') },
                },
                formatMoneyShort(price),
              ),
        ),
  );
}

/** Above the grid: the value of what has a price, the read's age, or why there is nothing. */
export function renderInventoryBar(state: InventoryOverlayState, now: Date): HTMLElement | null {
  switch (state.state) {
    case 'off':
      return null;
    case 'not_paired':
      return line('Link the extension to Floatline to see floats and prices here.');
    case 'problem':
      return line(state.problem.message);
    case 'answered':
      return answeredBar(state.inventory, now);
  }
}

function line(...words: Child[]): HTMLElement {
  return h('div', { class: 'value' }, logo(16), ...words.map((one) => h('span', {}, one)));
}

function answeredBar(inventory: ExtensionInventoryResponse, now: Date): HTMLElement {
  switch (inventory.state) {
    case 'not_read':
      return line('Your inventory is not read yet. Open Sell on Floatline to read it.');
    case 'private':
      return line(
        `Not read ${formatAgo(new Date(inventory.checkedAt), now)}: Steam says your inventory is private.`,
      );
    case 'steam_unavailable':
      return line(
        `Not read ${formatAgo(new Date(inventory.checkedAt), now)}: Steam did not answer.`,
      );
    case 'read': {
      const prices = inventory.copies.flatMap((copy) => {
        const price = shownPrice(copy);
        return price === null ? [] : [price];
      });
      const total = sumMoney(prices);
      const unpriced = inventory.copies.length - prices.length;
      const notes = [
        `read ${formatAgo(new Date(inventory.checkedAt), now)}`,
        unpriced > 0 ? `${String(unpriced)} without a price` : null,
        inventory.extent === 'cut_short' ? 'too large to read whole' : null,
      ].filter((note): note is string => note !== null);
      return line(
        'Inventory value',
        h(
          'span',
          { class: 'value-amount', attrs: { 'data-testid': 'inventory-value' } },
          total === null ? '—' : formatMoney(total),
        ),
        notes.join(' · '),
      );
    }
  }
}

export interface HelperActions {
  /** Makes the panel its header alone, or whole again. */
  readonly turn: () => void;
}

/** What Floatline offers for a copy. Gold is for what waits for the seller: on Steam's page nothing else is. */
function wayOf(copy: ExtensionInventoryCopy): {
  readonly words: string;
  readonly kind: 'gold' | 'outline';
} {
  switch (copy.here.state) {
    case 'listed':
      return { words: `Listed on Floatline · ${formatMoney(copy.here.price)}`, kind: 'outline' };
    case 'held':
      return { words: 'Sold on Floatline: send the offer', kind: 'gold' };
    case 'not_listed':
      return {
        words:
          copy.suggested === null
            ? 'List on Floatline'
            : `List on Floatline · ${formatMoney(copy.suggested)}`,
        kind: 'outline',
      };
  }
}

function link(className: string, href: string, words: string, kind?: string): HTMLElement {
  return h(
    'a',
    {
      class: className,
      attrs: {
        href,
        target: '_blank',
        rel: 'noreferrer',
        ...(kind === undefined ? {} : { 'data-kind': kind }),
      },
    },
    words,
  );
}

function price(label: string, amount: Money | null): HTMLElement | null {
  return amount === null ? null : h('span', {}, label, h('b', {}, formatMoney(amount)));
}

/** The panel for the copy the seller clicked, small or whole. Its picture and its kind stand in Steam's own details below. */
export function renderSidePanel(
  copy: ExtensionInventoryCopy,
  siteOrigin: string,
  small: boolean,
  { turn }: HelperActions,
): HTMLElement {
  const { name } = nameParts(copy.marketHashName);
  const way = wayOf(copy);
  const shown = shownPrice(copy);
  const prices = [price('Lowest listing', copy.lowestHere), price('Suggested', copy.suggested)];
  return h(
    'aside',
    {
      class: 'helper',
      attrs: { 'aria-label': 'Floatline, selected item', 'data-small': String(small) },
    },
    h(
      'button',
      {
        class: 'helper-head',
        attrs: { type: 'button', 'aria-expanded': String(!small) },
        on: { click: turn },
      },
      logo(18),
      h('span', { class: 'helper-name' }, name),
      small && shown !== null
        ? h('span', { class: 'helper-head-price' }, formatMoney(shown))
        : null,
      h('span', { class: 'helper-turn', attrs: { 'aria-hidden': 'true' } }),
    ),
    small
      ? null
      : h(
          'div',
          { class: 'helper-body' },
          copy.float === null
            ? null
            : h(
                'div',
                { class: 'helper-float' },
                h('span', {}, formatFloat(copy.float, 6)),
                wearBar(copy.float),
              ),
          prices.every((one) => one === null)
            ? null
            : h('div', { class: 'helper-prices' }, ...prices),
          h(
            'div',
            { class: 'helper-ways' },
            link(
              'ext-button',
              siteUrl(siteOrigin, SITE_PATHS.list),
              way.words,
              way.kind === 'gold' ? undefined : way.kind,
            ),
            copy.here.state === 'held'
              ? null
              : link('helper-link', siteUrl(siteOrigin, SITE_PATHS.instantSell), 'Sell instantly'),
          ),
        ),
  );
}

/**
 * The overlay on Steam's inventory page, on the seller's own inventory only. It asks the
 * background worker for Floatline's last read of the inventory (never Steam's page for anything
 * but which tiles are on it) and decorates the tiles as Steam draws them, page by page.
 */
import { ask } from '../../ask.ts';
import type { ExtensionInventoryCopy } from '../../contract.ts';
import type { InventoryOverlayState } from '../../messages.ts';
import { createStage } from '../../ui/redraw.ts';
import { addBundledFonts, createShadowHost, shadowStylesheet } from '../shadow.ts';
import css from './inventory.css?inline';
import tilesCss from './tiles.css?inline';
import { renderInventoryBar, renderSidePanel, renderTileDecoration } from './overlay-view.ts';
import { isOwnInventory, readInventoryTiles } from './page.ts';

const PAGE_STYLE_ID = 'floatline-inventory-style';

function addPageStyle(): void {
  if (document.getElementById(PAGE_STYLE_ID) !== null) return;
  const style = document.createElement('style');
  style.id = PAGE_STYLE_ID;
  // The tiles are Steam's own elements, so their decoration is styled from the page itself: by rules for it alone, and with
  // our variables on the grid and nowhere else.
  style.textContent = shadowStylesheet(tilesCss).replace(/:host\b/g, '#inventories');
  document.head.append(style);
}

function decorate(copies: ReadonlyMap<string, ExtensionInventoryCopy>): void {
  for (const tile of readInventoryTiles(document)) {
    if (tile.element.querySelector('.floatline-tile') !== null) continue;
    const copy = copies.get(tile.assetId);
    if (copy === undefined) continue;
    tile.element.append(renderTileDecoration(copy));
  }
}

async function start(): Promise<void> {
  if (!isOwnInventory(document)) return;
  const state: InventoryOverlayState = await ask({ kind: 'inventory_overlay' });
  if (state.state === 'off') return;
  addBundledFonts(document);
  addPageStyle();

  const barHost = createShadowHost(document, 'floatline-inventory-bar', css);
  const barContent = renderInventoryBar(state, new Date());
  if (barContent !== null) barHost.root.append(barContent);
  const inventories = document.getElementById('inventories');
  inventories?.before(barHost.host);

  if (state.state !== 'answered' || state.inventory.state !== 'read') return;
  const siteOrigin = state.siteOrigin;
  const copies = new Map(state.inventory.copies.map((copy) => [copy.assetId, copy]));
  decorate(copies);

  // Steam draws more tiles as the seller pages through the inventory.
  let pending = false;
  new MutationObserver(() => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      decorate(copies);
    });
  }).observe(document.body, { childList: true, subtree: true });

  const side = createShadowHost(document, 'floatline-inventory-side', css);
  /**
   * Over Steam's own details of the item, in their column, its top level with the top of the tiles' box, whatever stands over
   * that. Steam's narrow page hides the column: there, at the window's foot.
   */
  const place = () => {
    if (inventories === null) return;
    const column = document.querySelector('.inventory_page_right');
    const shown = column !== null && column.getClientRects().length > 0;
    side.host.toggleAttribute('data-foot', !shown);
    side.host.style.marginTop = '0';
    if (!shown) {
      if (side.host.parentElement !== inventories.parentElement) inventories.after(side.host);
      return;
    }
    if (side.host.parentElement !== column) column.prepend(side.host);
    const above = inventories.getBoundingClientRect().top - side.host.getBoundingClientRect().top;
    side.host.style.marginTop = `${String(Math.max(0, above))}px`;
  };
  // The tiles' side changes its size with the window and with what stands over the tiles, our line too.
  const sizes = new ResizeObserver(() => {
    if (side.host.isConnected) place();
  });
  sizes.observe(barHost.host);
  if (inventories?.parentElement) sizes.observe(inventories.parentElement);
  const mount = document.createElement('div');
  side.root.append(mount);
  const stage = createStage(mount);
  let { small } = state;
  const draw = (copy: ExtensionInventoryCopy) => {
    stage.draw(() =>
      renderSidePanel(copy, siteOrigin, small, {
        turn: () => {
          small = !small;
          // Unanswered, it folds all the same, and is whole again on the next page.
          void ask({ kind: 'helper_small', small }).catch(() => undefined);
          draw(copy);
        },
      }),
    );
  };
  document.addEventListener(
    'click',
    (event) => {
      const pressed =
        event.target instanceof Element ? event.target.closest('#inventories div.item') : null;
      if (pressed === null) return;
      const tile = readInventoryTiles(pressed.parentElement ?? document).find(
        (item) => item.element === pressed,
      );
      const copy = tile === undefined ? undefined : copies.get(tile.assetId);
      // Steam shows this one's details now: a protected copy's, another game's, or one Floatline has not read.
      if (copy === undefined) {
        side.host.remove();
        return;
      }
      draw(copy);
      place();
    },
    true,
  );
}

void start();

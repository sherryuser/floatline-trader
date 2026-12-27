/**
 * The overlay on Steam's inventory page, on the seller's own inventory only. It asks the
 * background worker for Floatline's last read of the inventory (never Steam's page for anything
 * but which tiles are on it) and decorates the tiles as Steam draws them, page by page.
 */
import { ask } from '../../ask.ts';
import type { ExtensionInventoryCopy } from '../../contract.ts';
import type { InventoryOverlayState } from '../../messages.ts';
import { addBundledFonts, createShadowHost, shadowStylesheet } from '../shadow.ts';
import css from './inventory.css?inline';
import { renderInventoryBar, renderSidePanel, renderTileDecoration } from './overlay-view.ts';
import { isOwnInventory, readInventoryTiles } from './page.ts';

const PAGE_STYLE_ID = 'floatline-inventory-style';

function addPageStyle(): void {
  if (document.getElementById(PAGE_STYLE_ID) !== null) return;
  const style = document.createElement('style');
  style.id = PAGE_STYLE_ID;
  // The tiles are Steam's own elements, so their decoration is styled from the page itself.
  style.textContent = shadowStylesheet(css).replace(/:host\b/g, ':root');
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
  const right = document.querySelector('.inventory_page_right');
  document.addEventListener(
    'click',
    (event) => {
      const target =
        event.target instanceof Element ? event.target.closest('div.item.app730.context2') : null;
      if (target === null) return;
      const tile = readInventoryTiles(target.parentElement ?? document).find(
        (item) => item.element === target,
      );
      const copy = tile === undefined ? undefined : copies.get(tile.assetId);
      if (tile === undefined || copy === undefined) {
        side.host.remove();
        return;
      }
      side.root.querySelector('aside')?.remove();
      side.root.append(
        renderSidePanel(
          { copy, imageUrl: tile.imageUrl, rarityColor: tile.rarityColor },
          siteOrigin,
        ),
      );
      if (!side.host.isConnected) {
        if (right !== null) right.prepend(side.host);
        else document.body.append(side.host);
      }
    },
    true,
  );
}

void start();

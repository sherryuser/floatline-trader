/**
 * Reading Steam's inventory page. Each copy is a tile `div.item.app730.context2#730_2_<asset>`
 * (trade-protected copies, `context16`, are left alone: they cannot be listed, and Floatline's read
 * does not hold them). Whether the page is the seller's own inventory is Steam's
 * `g_bViewingOwnProfile`, written in the page's own script; this reads that one word from the
 * script's text and nothing else of it.
 */

export interface InventoryTile {
  readonly assetId: string;
  readonly element: HTMLElement;
}

const TILE_ID = /^730_2_([1-9][0-9]{0,19})$/;

export function isOwnInventory(document: Document): boolean {
  return [...document.querySelectorAll('script:not([src])')].some((script) =>
    /\bg_bViewingOwnProfile\s*=\s*true\s*;/.test(script.textContent),
  );
}

export function readInventoryTiles(root: ParentNode): readonly InventoryTile[] {
  return [...root.querySelectorAll<HTMLElement>('div.item.app730.context2[id^="730_2_"]')].flatMap(
    (element) => {
      const assetId = TILE_ID.exec(element.id)?.[1];
      return assetId === undefined ? [] : [{ assetId, element }];
    },
  );
}

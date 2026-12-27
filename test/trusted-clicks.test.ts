import { beforeEach, describe, expect, it } from 'vitest';
import {
  createClickGate,
  holdSteamButton,
  isClickOn,
  watchTrustedClicks,
} from '../src/steam/trusted-clicks.ts';

function element(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`no #${id}`);
  return found;
}

describe('a report follows the seller’s own click', () => {
  it('allows one report for one click, and none without one', () => {
    const gate = createClickGate();
    expect(gate.take()).toBe(false);
    gate.record();
    expect(gate.take()).toBe(true);
    expect(gate.take()).toBe(false);
  });
});

describe('a click counts only on the very button Steam made', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div id="area">
        <div id="trade_confirmbtn" onclick="void 0"><span id="label">Make Offer</span></div>
        <textarea id="trade_offer_note"></textarea>
      </div>`;
  });

  it('counts the button and what is inside it', () => {
    const button = holdSteamButton(element('trade_confirmbtn'), 'onclick');
    expect(isClickOn(button, element('trade_confirmbtn'))).toBe(true);
    expect(isClickOn(button, element('label'))).toBe(true);
    expect(isClickOn(button, element('trade_offer_note'))).toBe(false);
  });

  it('does not count another element that was given the button’s id', () => {
    const button = holdSteamButton(element('trade_confirmbtn'), 'onclick');
    element('trade_confirmbtn').id = 'moved';
    element('trade_offer_note').id = 'trade_confirmbtn';
    expect(isClickOn(button, element('trade_confirmbtn'))).toBe(false);
  });

  it('does not count the button once it is moved, wrapped, removed or given another handler', () => {
    const original = element('trade_confirmbtn');
    const button = holdSteamButton(original, 'onclick');
    const wrapper = document.createElement('div');
    original.replaceWith(wrapper);
    wrapper.append(original);
    expect(isClickOn(button, original)).toBe(false);

    document.body.innerHTML =
      '<div id="area"><div id="trade_confirmbtn" onclick="void 0"></div></div>';
    const again = holdSteamButton(element('trade_confirmbtn'), 'onclick');
    element('trade_confirmbtn').setAttribute('onclick', 'void 1');
    expect(isClickOn(again, element('trade_confirmbtn'))).toBe(false);

    document.body.innerHTML =
      '<div id="area"><div id="trade_confirmbtn" onclick="void 0"></div></div>';
    const removed = element('trade_confirmbtn');
    const held = holdSteamButton(removed, 'onclick');
    removed.remove();
    expect(isClickOn(held, removed)).toBe(false);
  });

  it('does not count a click a script makes, even on the very button', () => {
    const seen: string[] = [];
    watchTrustedClicks(window, holdSteamButton(element('trade_confirmbtn'), 'onclick'), () => {
      seen.push('click');
    });
    element('label').click();
    element('trade_confirmbtn').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(seen).toEqual([]);
  });
});

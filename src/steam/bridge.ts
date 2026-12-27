/**
 * How the extension's two scripts on one Steam page talk: the agent, which runs in the page's own
 * world to read Steam's variables and call Steam's own functions, and the panel, which runs apart
 * from the page and talks to the rest of the extension. They meet through `window.postMessage`
 * under one channel name per page, and each side checks every message's shape before acting.
 */
import { field, oneOf } from './shape.ts';
import type { Reader } from './shape.ts';

export interface Bridge<ToAgent, ToPanel> {
  toAgent(target: Window, message: ToAgent): void;
  toPanel(target: Window, message: ToPanel): void;
  openToAgent(data: unknown): ToAgent | null;
  openToPanel(data: unknown): ToPanel | null;
}

const side = oneOf(['agent', 'panel']);

export function createBridge<ToAgent, ToPanel>(
  channel: string,
  readToAgent: Reader<ToAgent>,
  readToPanel: Reader<ToPanel>,
): Bridge<ToAgent, ToPanel> {
  function open<T>(data: unknown, to: 'agent' | 'panel', read: Reader<T>): T | null {
    if (field(data, 'channel') !== channel || side(field(data, 'to')) !== to) return null;
    return read(field(data, 'message'));
  }
  return {
    // The page's own origin only: these messages never leave Steam's page.
    toAgent: (target, message) => {
      target.postMessage({ channel, to: 'agent', message }, target.location.origin);
    },
    toPanel: (target, message) => {
      target.postMessage({ channel, to: 'panel', message }, target.location.origin);
    },
    openToAgent: (data) => open(data, 'agent', readToAgent),
    openToPanel: (data) => open(data, 'panel', readToPanel),
  };
}

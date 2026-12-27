/** Asking the background worker, from any of the extension's pages and scripts. */
import type { Request, Responses } from './messages.ts';

export async function ask<R extends Request>(request: R): Promise<Responses[R['kind']]> {
  const answer: Responses[R['kind']] = await chrome.runtime.sendMessage(request);
  return answer;
}

/** Asking the background worker, from any of the extension's pages and scripts. */
import type { Request, Responses } from './messages.ts';

/** Fails where nothing comes back: the browser may stop the worker while it is at the answer. */
export async function ask<R extends Request>(request: R): Promise<Responses[R['kind']]> {
  const answer: Responses[R['kind']] | undefined = await chrome.runtime.sendMessage(request);
  if (answer === undefined) throw new Error('The background worker gave no answer');
  return answer;
}

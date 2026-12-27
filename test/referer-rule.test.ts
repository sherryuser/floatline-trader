// @vitest-environment node
/** One request goes with its buyer's page as the `Referer`, or does not go; and no rule is left. */
import { describe, expect, it } from 'vitest';
import { refererFor } from '../src/background/steam/referer-rule.ts';

function browser(takes: boolean) {
  const log: string[] = [];
  const withReferer = refererFor({
    set: (referer) => {
      log.push(`set ${referer}`);
      return Promise.resolve(takes);
    },
    clear: () => {
      log.push('cleared');
      return Promise.resolve();
    },
  });
  return { log, withReferer };
}

describe('the send’s Referer', () => {
  it('stands for the one request, and is cleared also when that fails', async () => {
    const { log, withReferer } = browser(true);
    const sent = await withReferer('page of buyer 1', () => {
      log.push('sent');
      return Promise.resolve('answer');
    });
    expect(sent).toBe('answer');
    await expect(
      withReferer('page of buyer 2', () => Promise.reject(new Error('no answer'))),
    ).rejects.toThrow('no answer');
    expect(log).toEqual([
      ...['set page of buyer 1', 'sent', 'cleared'],
      ...['set page of buyer 2', 'cleared'],
    ]);
  });

  it('without the browser’s word for it, nothing is sent', async () => {
    const { log, withReferer } = browser(false);
    expect(
      await withReferer('page of buyer 1', () => {
        log.push('sent');
        return Promise.resolve('answer');
      }),
    ).toBeNull();
    expect(log).not.toContain('sent');
  });

  it('two at once are a mistake of ours, never one buyer’s offer with another’s page', async () => {
    const { withReferer } = browser(true);
    const first = withReferer('page of buyer 1', () => Promise.resolve('answer'));
    await expect(withReferer('page of buyer 2', () => Promise.resolve('answer'))).rejects.toThrow(
      'Two offers were sent at once',
    );
    expect(await first).toBe('answer');
  });
});

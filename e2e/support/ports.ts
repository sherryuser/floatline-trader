/**
 * The ports the browser tests take on this computer: written into the test build (`package.json`), so they are always these.
 * Two runs at once would answer each other's requests, so a run does not start while one of them is taken.
 */
import { createServer } from 'node:net';

export const PORTS = {
  api: 3391,
  steamCommunity: 3392,
  steamApi: 3393,
  steamSignIn: 3196,
} as const;

function isTaken(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => {
      resolve(true);
    });
    probe.listen(port, '127.0.0.1', () => {
      probe.close(() => {
        resolve(false);
      });
    });
  });
}

/** Runs before the first test (`playwright.config.ts`). */
export default async function refuseTakenPorts(): Promise<void> {
  const all = Object.values(PORTS);
  const taken: number[] = [];
  for (const port of all) if (await isTaken(port)) taken.push(port);
  if (taken.length === 0) return;
  console.error(
    `Not started: port ${taken.join(', ')} is taken, most likely by another run of these tests. One runs at a time on a computer, on ports ${all.join(', ')}.`,
  );
  process.exit(1);
}

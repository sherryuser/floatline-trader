/**
 * The extension's service worker as Chrome's DevTools protocol reports it
 * (`ServiceWorker.workerVersionUpdated`), read for the end-to-end test that stops the worker and
 * then pairs from the site (`e2e/support/harness.ts`, `stopSettledWorker`).
 *
 * Two rules:
 *
 * - **Stop only an activated version.** A stop that lands while the first version's install event
 *   is still outstanding makes Chrome discard that version (`redundant`). The extension then has
 *   no worker at all until the browser restarts, and Chrome answers every message sent to it,
 *   about 1.4 seconds later, with "Could not establish connection. Receiving end does not exist."
 *   (the page reads an empty answer). Chrome puts a worker to sleep only once it is activated, so
 *   that is a debugger cutting an installation short, not the sleep the test is about.
 * - **A stop is done when the version says `stopped` after the stop was sent.** A version's first
 *   report can already say `stopped` (status `new`, before it ever ran), so a `stopped` seen at
 *   any time does not show that the stop happened.
 */

/** As the protocol names them. */
export type RunningStatus = 'stopped' | 'starting' | 'running' | 'stopping';
export type VersionStatus =
  'new' | 'installing' | 'installed' | 'activating' | 'activated' | 'redundant';

/** The fields of the protocol's `ServiceWorkerVersion` read here. */
export interface ProtocolVersion {
  readonly versionId: string;
  readonly scriptURL: string;
  readonly runningStatus: RunningStatus;
  readonly status: VersionStatus;
}

export interface WorkerReport {
  readonly versionId: string;
  readonly runningStatus: RunningStatus;
  readonly status: VersionStatus;
}

/** What became of a stop, read from the reports that came after it was sent. */
export type StopOutcome = 'stopping' | 'stopped' | 'discarded';

/** The reports about this extension's worker among one event's versions. */
export function extensionReports(
  versions: readonly ProtocolVersion[],
  extensionId: string,
): WorkerReport[] {
  return versions
    .filter((version) => version.scriptURL.startsWith(`chrome-extension://${extensionId}/`))
    .map(({ versionId, runningStatus, status }) => ({ versionId, runningStatus, status }));
}

function latestOf(reports: readonly WorkerReport[]): Map<string, WorkerReport> {
  const latest = new Map<string, WorkerReport>();
  for (const report of reports) latest.set(report.versionId, report);
  return latest;
}

/** The version a stop may go to: by its latest report activated and running; null while none is. */
export function versionToStop(reports: readonly WorkerReport[]): string | null {
  for (const report of latestOf(reports).values()) {
    if (report.status === 'activated' && report.runningStatus === 'running')
      return report.versionId;
  }
  return null;
}

export function stopOutcome(after: readonly WorkerReport[], versionId: string): StopOutcome {
  const own = after.filter((report) => report.versionId === versionId);
  if (own.some((report) => report.status === 'redundant')) return 'discarded';
  return own.some((report) => report.runningStatus === 'stopped') ? 'stopped' : 'stopping';
}

/** Whether the version is stopped now, by its latest report. */
export function isStopped(reports: readonly WorkerReport[], versionId: string): boolean {
  return latestOf(reports).get(versionId)?.runningStatus === 'stopped';
}

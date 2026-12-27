import { describe, expect, it } from 'vitest';
import { DEVELOPMENT_EXTENSION_ID } from '../src/manifest.ts';
import {
  extensionReports,
  isStopped,
  stopOutcome,
  versionToStop,
} from './support/worker-versions.ts';
import type { RunningStatus, VersionStatus, WorkerReport } from './support/worker-versions.ts';

const ID = DEVELOPMENT_EXTENSION_ID;

/** One version's reports, in the order Chrome sends them. */
function reports(...pairs: (readonly [RunningStatus, VersionStatus])[]): WorkerReport[] {
  return pairs.map(([runningStatus, status]) => ({ versionId: '0', runningStatus, status }));
}

/** The first install, not yet over. */
const INSTALLING = reports(
  ['starting', 'new'],
  ['starting', 'installing'],
  ['running', 'installing'],
);

/** The first install over, as an idle worker is when Chrome puts it to sleep. */
const SETTLED = reports(
  ['starting', 'new'],
  ['starting', 'installing'],
  ['running', 'installing'],
  ['running', 'installed'],
  ['running', 'activating'],
  ['running', 'activated'],
);

describe('reading the extension’s worker from the DevTools protocol', () => {
  it('keeps only the extension’s own worker', () => {
    const other = 'b'.repeat(32);
    const versions = [
      { versionId: '0', scriptURL: `chrome-extension://${ID}/background.js` },
      { versionId: '1', scriptURL: 'https://floatline.test/worker.js' },
      { versionId: '2', scriptURL: `chrome-extension://${other}/background.js` },
    ].map((version) => ({ ...version, runningStatus: 'running', status: 'activated' }) as const);
    expect(extensionReports(versions, ID)).toEqual([
      { versionId: '0', runningStatus: 'running', status: 'activated' },
    ]);
  });

  it('never stops a worker that is still installing: Chrome would discard it, not put it to sleep', () => {
    expect(versionToStop(INSTALLING)).toBeNull();
    expect(versionToStop(reports(['stopped', 'new'], ['starting', 'new']))).toBeNull();
    expect(versionToStop(reports(['running', 'activating']))).toBeNull();
  });

  it('stops the version that is activated and running', () => {
    expect(versionToStop(SETTLED)).toBe('0');
    expect(versionToStop([...SETTLED, ...reports(['stopping', 'activated'])])).toBeNull();
  });

  it('counts a stop as done only when the version says stopped after the stop was sent', () => {
    // A version's first report can say stopped, before it ever ran: that is not the stop.
    const first = reports(['stopped', 'new'], ['starting', 'new']);
    expect(first.some((report) => report.runningStatus === 'stopped')).toBe(true);
    expect(stopOutcome([], '0')).toBe('stopping');
    expect(stopOutcome(reports(['stopping', 'activated']), '0')).toBe('stopping');
    const stopped = reports(['stopping', 'activated'], ['stopped', 'activated']);
    expect(stopOutcome(stopped, '0')).toBe('stopped');
    // Started again by whatever came next, it was still stopped once.
    expect(stopOutcome([...stopped, ...reports(['starting', 'activated'])], '0')).toBe('stopped');
    expect(stopOutcome(stopped, '1')).toBe('stopping');
  });

  it('tells a worker discarded by a stop during its install from one put to sleep', () => {
    const discarded = reports(
      ['stopping', 'installing'],
      ['stopping', 'redundant'],
      ['stopped', 'redundant'],
    );
    expect(stopOutcome(discarded, '0')).toBe('discarded');
  });

  it('says whether the worker is stopped now, by its latest report', () => {
    const stopped = [...SETTLED, ...reports(['stopping', 'activated'], ['stopped', 'activated'])];
    expect(isStopped(stopped, '0')).toBe(true);
    expect(isStopped([...stopped, ...reports(['starting', 'activated'])], '0')).toBe(false);
    expect(isStopped(SETTLED, '0')).toBe(false);
  });
});

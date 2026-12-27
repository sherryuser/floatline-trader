// @vitest-environment node
/** The licences a package carries for the parts others made (`scripts/notices.ts`). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { describe, expect, it } from 'vitest';
import { scriptBuildOptions } from '../scripts/bundle.ts';
import { noticesOf } from '../scripts/notices.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('the notices in a package', () => {
  it('hold the licence of every package in the worker, of the font, the icons and the paisley', async () => {
    const { metafile } = await esbuild.build({
      ...scriptBuildOptions(root, ['background'], {
        apiOrigin: 'https://api.example.com',
        siteOrigins: ['https://example.com'],
      }),
      write: false,
      metafile: true,
      outdir: join(root, 'measure'),
    });
    const notices = noticesOf(metafile, root);
    expect(notices).toMatch(/=\nzod\n=+\n\nMIT License\n\nCopyright \(c\) \d{4} /);
    expect(notices).toContain('Permission is hereby granted, free of charge');
    expect(notices).toContain('SIL OPEN FONT LICENSE Version 1.1');
    expect(notices).toContain('Solar icon set');
    expect(notices).toContain('by Aliraeisdanaei, from Wikimedia Commons');
  });

  it('are not made for a package that brings no licence', () => {
    const folder = mkdtempSync(join(tmpdir(), 'notices-'));
    try {
      const path = join(folder, 'node_modules/@somebody/part/index.js');
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '');
      const output = {
        ...{ bytes: 1, imports: [], exports: [] },
        inputs: { [path]: { bytesInOutput: 1 } },
      };
      expect(() => noticesOf({ inputs: {}, outputs: { 'a.js': output } }, root)).toThrow(
        '@somebody/part is in the build and brings no licence',
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

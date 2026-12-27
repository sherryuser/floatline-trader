/**
 * Fails when this repository holds something it may not (`forbidden-content.ts`):
 * `node scripts/check-contents.ts`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { forbiddenIn, said } from './forbidden-content.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** What installing, building and testing make; none of it is committed (`.gitignore`). */
const MADE =
  /^(?:node_modules|dist|dist-development|dist-e2e|test-results|playwright-report|\.git)$/;

function filesIn(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (directory === root && MADE.test(entry.name)) return [];
    return entry.isDirectory() ? filesIn(path) : [path];
  });
}

const files = filesIn(root).map((path) => ({
  path: relative(root, path).split(sep).join('/'),
  bytes: readFileSync(path),
}));
const findings = forbiddenIn(files);
for (const finding of findings) console.error(said(finding));
if (findings.length > 0) process.exit(1);
console.log(`${String(files.length)} files, and nothing in them that may not be here.`);

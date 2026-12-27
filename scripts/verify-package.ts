/**
 * Whether a package from a store is this source: `node scripts/verify-package.ts <folder>`, where the
 * folder is the package unpacked, or the one the browser keeps the installed extension in.
 *
 * It reads from the package's manifest which API and site it was built for, says them, builds the
 * same from this source and compares every file byte for byte. A store and a browser change a package
 * in three places, each allowed here:
 *
 * - the store's signatures (`_metadata/`), which are passed over;
 * - the fields they add to the manifest (`ADDED_FIELDS`), which are named;
 * - the icons, which a browser writes anew as it installs: any that differ are named, to be looked at.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { comparePackages, addressesOf } from './package-compare.ts';
import type { PackageFiles } from './package-compare.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function read(folder: string): PackageFiles {
  const files = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory() ? files(path) : [path];
    });
  return new Map(
    files(folder).map((path) => [
      relative(folder, path).split(sep).join('/'),
      new Uint8Array(readFileSync(path)),
    ]),
  );
}

const [folder] = process.argv.slice(2);
if (folder === undefined) {
  console.error('Name the folder of the unpacked package: node scripts/verify-package.ts <folder>');
  process.exit(1);
}
const published = read(resolve(folder));
const addresses = addressesOf(published);
if (addresses === null) {
  console.error('That folder holds no manifest of a Floatline Trader store package.');
  process.exit(1);
}
console.log(`Built for the API at ${addresses.api} and the site at ${addresses.sites.join(', ')}.`);

const built = mkdtempSync(join(tmpdir(), 'floatline-trader-'));
try {
  const sites = addresses.sites.flatMap((site) => ['--site', site]);
  const build = spawnSync(
    process.execPath,
    [join(root, 'scripts/build.ts'), '--store', '--out', built, '--api', addresses.api, ...sites],
    { stdio: 'inherit' },
  );
  // Never `process.exit` in here: it would leave the folder behind.
  if (build.status !== 0) process.exitCode = 1;
  else {
    const { different, icons, added } = comparePackages(published, read(built));
    if (added.length > 0) console.log(`Added to the manifest: ${added.join(', ')}.`);
    if (icons.length > 0) console.log(`Written anew, so look at them: ${icons.join(', ')}.`);
    if (different.length > 0) {
      for (const line of different) console.error(line);
      console.error('This package is not this source.');
      process.exitCode = 1;
    } else {
      console.log('Everything else is this source, byte for byte.');
    }
  }
} finally {
  rmSync(built, { recursive: true, force: true });
}

/**
 * `THIRD_PARTY_NOTICES.txt`, which every package carries: who made the parts that are not Floatline's, and
 * the licences that ask to go along with them. The packages are read off what the bundler took in, so
 * one added later is here by itself, or stops the build when it brings no licence.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Metafile } from 'esbuild';

export const NOTICES_FILE = 'THIRD_PARTY_NOTICES.txt';

const IN_A_PACKAGE = /^(.*\/node_modules\/(@[^/]+\/[^/]+|[^/]+))\//;

/** The packages whose code is in what was built, by name, with the folder each was read from. */
function packagesIn(metafile: Metafile): ReadonlyMap<string, string> {
  const inputs = Object.values(metafile.outputs)
    .flatMap((output) => Object.entries(output.inputs))
    .filter(([, input]) => input.bytesInOutput > 0)
    // The bundler names its files from where it runs.
    .map(([path]) => resolve(path).replaceAll('\\', '/'));
  return new Map(
    inputs.flatMap((path) => {
      const [, folder, name] = IN_A_PACKAGE.exec(path) ?? [];
      return folder === undefined || name === undefined ? [] : [[name, folder] as const];
    }),
  );
}

function licenceIn(folder: string, name: string): string {
  const file = readdirSync(folder).find((entry) => /^licen[cs]e(?:\.(?:md|txt))?$/i.test(entry));
  if (file === undefined) throw new Error(`${name} is in the build and brings no licence`);
  return readFileSync(join(folder, file), 'utf8').trim();
}

/** The notices of what was built from `root`. */
export function noticesOf(metafile: Metafile, root: string): string {
  const parts = [
    ...[...packagesIn(metafile)]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, folder]) => [name, licenceIn(folder, name)] as const),
    [
      'Geist Mono',
      readFileSync(join(root, 'assets/fonts/geist-mono/OFL.txt'), 'utf8').trim(),
    ] as const,
    [
      'Solar icon set',
      [
        'By 480 Design (https://icon-sets.iconify.design/solar/), under the Creative Commons Attribution 4.0',
        'International license (https://creativecommons.org/licenses/by/4.0/). The interface icons are taken from it, but',
        'for the one for selling, which is Floatline’s own. Their files were changed: some attributes were taken out.',
      ].join('\n'),
    ] as const,
    [
      'Paisley',
      [
        'The paisley in the pattern is by Aliraeisdanaei, from Wikimedia Commons, given to the public domain (CC0 1.0,',
        'https://creativecommons.org/publicdomain/zero/1.0/).',
      ].join('\n'),
    ] as const,
    ['cyrb53', 'A hash by bryc (https://github.com/bryc/code), in the public domain.'] as const,
  ];
  return [
    'Floatline Trader carries these parts made by others.',
    ...parts.map(([name, text]) => `${'='.repeat(72)}\n${name}\n${'='.repeat(72)}\n\n${text}`),
  ]
    .join('\n\n')
    .concat('\n');
}

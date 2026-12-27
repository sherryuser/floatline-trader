/**
 * Builds the extension into a folder a browser loads: `node scripts/build.ts`.
 *
 *   --out <dir>       where to write it (default `dist` for the store, `dist-development` else, so
 *                     that one is never taken for the other)
 *   --api <origin>    Floatline's API (default http://localhost:3200)
 *   --site <origin>   Floatline's site, once or more (default http://localhost:3100); the first is the one
 *                     the extension's links open
 *   --store           a build for the store: no development key, so the store gives its own id;
 *                     --api and --site must then be given, over https:, on public hosts
 *   --test            a build for the tests: with --steam-community and --steam-api, each
 *                     http://127.0.0.1:<port>, it talks to the tests' fake Steam instead of Steam
 *   --recorder <dir>  Floatline's own development and test builds: the folder of a recorder of what Steam answers,
 *                     which is not in this repository. Never with --store
 *
 * TypeScript is bundled by esbuild, one file per script; stylesheets are bundled with their
 * pictures inlined. From elsewhere the popup and the welcome page load the three font families they
 * name, and the popup the pictures of the seller and their items, at the addresses Floatline gives.
 */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as esbuild from 'esbuild';
import { resolveBuildOptions } from '../src/build-options.ts';
import { isScriptName, recorderIn, SCRIPT_ENTRIES, scriptBuildOptions } from './bundle.ts';
import { noticesOf, NOTICES_FILE } from './notices.ts';
import { buildManifest } from '../src/manifest.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageJson: unknown = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const packageVersion: unknown =
  typeof packageJson === 'object' && packageJson !== null
    ? Reflect.get(packageJson, 'version')
    : null;
if (typeof packageVersion !== 'string') throw new Error('package.json has no version');
const version = packageVersion;

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    api: { type: 'string' },
    site: { type: 'string', multiple: true },
    store: { type: 'boolean', default: false },
    test: { type: 'boolean', default: false },
    'steam-community': { type: 'string' },
    'steam-api': { type: 'string' },
    recorder: { type: 'string' },
  },
});

const resolved = resolveBuildOptions({
  api: values.api,
  sites: values.site,
  store: values.store,
  test: values.test,
  steamCommunity: values['steam-community'],
  steamApi: values['steam-api'],
});
if (!resolved.ok) {
  console.error(resolved.reason);
  process.exit(1);
}
if (values.store && values.recorder !== undefined) {
  console.error('A store build cannot carry the recorder');
  process.exit(1);
}
const out = resolve(root, values.out ?? (values.store ? 'dist' : 'dist-development'));

const { apiOrigin, siteOrigins, steamCommunityOrigin, steamApiOrigin, steamLoginOrigin } =
  resolved.options;

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const scripts = await esbuild.build({
  ...scriptBuildOptions(root, Object.keys(SCRIPT_ENTRIES).filter(isScriptName), {
    apiOrigin,
    siteOrigins,
    steamCommunityOrigin,
    steamApiOrigin,
    steamLoginOrigin,
    recorder: values.recorder === undefined ? undefined : resolve(root, values.recorder),
  }),
  metafile: true,
  outdir: out,
});
if (values.store) {
  const left = recorderIn({
    metafile: scripts.metafile,
    texts: await Promise.all(
      Object.keys(SCRIPT_ENTRIES).map(async (name) => ({
        path: `${name}.js`,
        text: await readFile(join(out, `${name}.js`), 'utf8'),
      })),
    ),
  });
  if (left.length > 0) {
    await rm(out, { recursive: true, force: true });
    console.error(`A store build cannot carry the recorder: ${left.join(', ')}`);
    process.exit(1);
  }
}

await esbuild.build({
  entryPoints: {
    popup: join(root, 'src/popup/popup.css'),
    welcome: join(root, 'src/welcome/welcome.css'),
  },
  outdir: out,
  bundle: true,
  loader: { '.svg': 'dataurl' },
  external: ['https://*'],
  logLevel: 'warning',
});

await cp(join(root, 'src/popup/popup.html'), join(out, 'popup.html'));
await cp(join(root, 'src/welcome/welcome.html'), join(out, 'welcome.html'));
await cp(join(root, 'assets/icons-toolbar'), join(out, 'icons'), { recursive: true });
await writeFile(join(out, NOTICES_FILE), noticesOf(scripts.metafile, root));

const manifest = buildManifest({
  apiOrigin,
  siteOrigins,
  steamCommunityOrigin,
  steamApiOrigin,
  version,
  withDevelopmentKey: !values.store,
});
await writeFile(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

console.log(
  `Built ${out} for ${apiOrigin} (site ${siteOrigins.join(', ')}; Steam ${steamCommunityOrigin}, ${steamApiOrigin})${values.store ? ', store build' : values.test ? ', test build' : ''}`,
);

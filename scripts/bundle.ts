/**
 * How the extension's scripts are bundled: one place for the build (`scripts/build.ts`) and the
 * tests that measure and inspect what it makes (`test/script-budget.test.ts`, `isolation`).
 * Plain minification, no source maps shipped, no obfuscation.
 */
import { join, resolve } from 'node:path';
import * as esbuild from 'esbuild';
import { STEAM_HOSTS } from '../src/manifest.ts';

export const SCRIPT_ENTRIES = {
  background: 'src/background/main.ts',
  popup: 'src/popup/main.ts',
  welcome: 'src/welcome/main.ts',
  'trade-offer-agent': 'src/steam/trade-offer/agent-main.ts',
  'trade-offer-panel': 'src/steam/trade-offer/panel.ts',
  'sent-offers-agent': 'src/steam/sent-offers/agent-main.ts',
  'sent-offers-panel': 'src/steam/sent-offers/panel.ts',
  'inventory-overlay': 'src/steam/inventory/overlay.ts',
  'api-key-warning': 'src/steam/api-key/main.ts',
} as const;

export type ScriptName = keyof typeof SCRIPT_ENTRIES;

export function isScriptName(name: string): name is ScriptName {
  return name in SCRIPT_ENTRIES;
}

/** The scripts that run on Steam's pages. */
export const STEAM_PAGE_SCRIPTS: readonly ScriptName[] = [
  'trade-offer-agent',
  'trade-offer-panel',
  'sent-offers-agent',
  'sent-offers-panel',
  'inventory-overlay',
  'api-key-warning',
];

/** `import css from './x.css?inline'`: the stylesheet, bundled, as text (for Steam pages). */
export const inlineCss: esbuild.Plugin = {
  name: 'inline-css',
  setup(build) {
    build.onResolve({ filter: /\.css\?inline$/ }, (args) => ({
      path: resolve(args.resolveDir, args.path.replace(/\?inline$/, '')),
      namespace: 'inline-css',
    }));
    build.onLoad({ filter: /.*/, namespace: 'inline-css' }, async (args) => {
      const result = await esbuild.build({
        entryPoints: [args.path],
        bundle: true,
        write: false,
        minify: true,
        loader: { '.svg': 'dataurl' },
        external: ['https://*'],
      });
      const text = result.outputFiles[0]?.text ?? '';
      return { contents: text, loader: 'text', watchFiles: [args.path] };
    });
  },
};

/**
 * What built scripts hold of the recorder of Steam's answers (`ScriptSettings`): its files, and any word of it. A store
 * build holds none.
 */
export function recorderIn(built: {
  readonly metafile: esbuild.Metafile;
  readonly texts: readonly { readonly path: string; readonly text: string }[];
}): readonly string[] {
  const files = Object.values(built.metafile.outputs)
    .flatMap((output) => Object.entries(output.inputs))
    .filter(([path, input]) => input.bytesInOutput > 0 && /(?:^|\/)recorder\/[^/]+\.ts$/.test(path))
    .map(([path]) => path);
  const words = built.texts.flatMap(({ path, text }) =>
    [...text.matchAll(/record(?:er|ing)\w*|steam-recording/gi)].map(
      (match) => `"${match[0]}" in ${path}`,
    ),
  );
  return [...new Set([...files, ...words])].sort();
}

export interface ScriptSettings {
  readonly apiOrigin: string;
  readonly siteOrigins: readonly string[];
  /** Steam's hosts; the real ones when not named (only a test build names others). */
  readonly steamCommunityOrigin?: string;
  readonly steamApiOrigin?: string;
  readonly steamLoginOrigin?: string;
  /**
   * The folder of the recorder of Steam's answers, whose `background.ts` and `popup.ts` are built in place of the two here.
   * Floatline's own development and test builds alone name one: it is not in this repository.
   */
  readonly recorder?: string | undefined;
}

export function scriptBuildOptions(
  root: string,
  names: readonly ScriptName[],
  settings: ScriptSettings,
): esbuild.BuildOptions {
  const { recorder } = settings;
  const entryOf = (name: ScriptName) =>
    recorder !== undefined && (name === 'background' || name === 'popup')
      ? join(recorder, `${name}.ts`)
      : join(root, SCRIPT_ENTRIES[name]);
  return {
    entryPoints: Object.fromEntries(names.map((name) => [name, entryOf(name)])),
    bundle: true,
    format: 'iife',
    target: 'chrome111',
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    define: {
      FLOATLINE_BUILD: JSON.stringify({
        apiOrigin: settings.apiOrigin,
        siteOrigins: settings.siteOrigins,
        steamCommunityOrigin: settings.steamCommunityOrigin ?? STEAM_HOSTS.community,
        steamApiOrigin: settings.steamApiOrigin ?? STEAM_HOSTS.api,
        steamLoginOrigin: settings.steamLoginOrigin ?? STEAM_HOSTS.login,
      }),
      FLOATLINE_RECORDER: JSON.stringify(recorder !== undefined),
    },
    // The bundled font arrives as bytes, given to the page as data: no request for it.
    loader: { '.woff2': 'binary' },
    plugins: [inlineCss],
    logLevel: 'warning',
  };
}

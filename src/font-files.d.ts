/** A font file, bundled into the script as bytes by the build (`scripts/build.ts`). */
declare module '*.woff2' {
  const bytes: Uint8Array<ArrayBuffer>;
  export default bytes;
}

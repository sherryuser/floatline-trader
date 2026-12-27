/** A stylesheet bundled as text by the build (`scripts/build.ts`, the `inline-css` plugin). */
declare module '*.css?inline' {
  const css: string;
  export default css;
}

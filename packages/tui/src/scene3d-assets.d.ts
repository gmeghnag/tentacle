/**
 * An `.html` asset imported with `{ type: "text" }`: Bun inlines the file's
 * bytes, so the compiled binary carries the committed viewer page
 * (`packages/tui/src/scene3d-page.ts`).
 */
declare module "*.html" {
  const content: string;
  export default content;
}

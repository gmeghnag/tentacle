/**
 * A markdown link's target as the page may render it: only `https:`, `http:`
 * and `mailto:` become a link (opened in a new tab, no referrer, no opener);
 * anything else (`javascript:`, `data:`, relative paths) stays plain text.
 * The text is model output: it never decides what the page executes.
 */
export function safeHref(href: string): string | null {
  try {
    const url = new URL(href);
    return url.protocol === "https:" || url.protocol === "http:" || url.protocol === "mailto:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

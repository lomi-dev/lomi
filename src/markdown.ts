export const isMarkdownFile = (relative: string) =>
  /\.(md|markdown)$/i.test(relative);

export function markdownTarget(href: string, relative: string) {
  if (!href || /[\u0000-\u001f\u007f]/.test(href)) return null;
  try {
    if (href.startsWith("#"))
      return {
        kind: "fragment" as const,
        value: decodeURIComponent(href.slice(1)),
      };
    if (/^https?:\/\//i.test(href))
      return { kind: "external" as const, value: new URL(href).href };
    if (/^[a-z][a-z\d+.-]*:/i.test(href) || /^[\\/]{2}/.test(href)) return null;
    const base = relative.split(/[\\/]/).map(encodeURIComponent).join("/");
    // URL drops every ".." above its root, so the project sits one folder below
    // it. A link cannot name this folder, because the name is longer than it.
    const project = `/${"_".repeat(href.length + 1)}/`;
    const url = /^[\\/]/.test(href)
      ? new URL(`.${href}`, `https://markdown.invalid${project}`)
      : new URL(href, `https://markdown.invalid${project}${base}`);
    if (url.origin !== "https://markdown.invalid") return null;
    if (!url.pathname.startsWith(project)) return null;
    const path = decodeURIComponent(url.pathname.slice(project.length));
    if (!path || /[\u0000-\u001f\u007f\\]/.test(path)) return null;
    return { kind: "file" as const, value: path };
  } catch {
    return null;
  }
}

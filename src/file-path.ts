export const isWindowsPath = (root: string) =>
  /^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(root);

// Relative paths inherit their root's separator rules. Backslashes are valid
// filename characters on Unix, including in names that resemble drive paths.
export const normalizePath = (path: string, root = path) =>
  (isWindowsPath(root)
    ? path
        .replaceAll("\\", "/")
        .replace(/^\/\/\?\/UNC\//i, "//")
        .replace(/^\/\/\?\/(?=[a-z]:\/)/i, "")
    : path
  ).replace(/\/$/, "");

/** A path as shown to people: no Windows `\\?\` prefix, which Rust's canonical paths carry. */
export const displayPath = (path: string) =>
  path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\(?=[a-z]:\\)/i, "");

export const parentPath = (path: string, root = path) =>
  normalizePath(path, root).split("/").slice(0, -1).join("/");

export const pathBasename = (path: string, root = path) =>
  (isWindowsPath(root)
    ? path.replace(/[\\/]+$/, "").split(/[\\/]/)
    : path.replace(/\/+$/, "").split("/")
  ).pop() || path;

export function joinFilePath(root: string, relative: string) {
  if (!isWindowsPath(root)) return `${root.replace(/\/$/, "")}/${relative}`;
  const separator = root.includes("\\") ? "\\" : "/";
  return (
    root.replace(/[\\/]$/, "") +
    separator +
    relative.replace(/[\\/]/g, separator)
  );
}

/** Whether two root and relative pairs spell the same full path. */
export function sameFilePath(
  a: { root: string; relative: string },
  b: { root: string; relative: string },
) {
  const path = (file: { root: string; relative: string }) =>
    normalizePath(joinFilePath(file.root, file.relative), file.root);
  return path(a) === path(b);
}

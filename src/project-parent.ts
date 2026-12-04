// The default location for new and cloned projects.
export const PARENT_KEY = "lomi.project-parent.v1";
const parentListeners = new Set<() => void>();

export function rememberedParent() {
  try {
    return localStorage.getItem(PARENT_KEY);
  } catch {
    return null;
  }
}

export function rememberParent(path: string) {
  try {
    localStorage.setItem(PARENT_KEY, path);
  } catch {
    // Only the default location is lost.
  }
  for (const listener of parentListeners) listener();
}

export function subscribeParent(listener: () => void) {
  parentListeners.add(listener);
  return () => void parentListeners.delete(listener);
}

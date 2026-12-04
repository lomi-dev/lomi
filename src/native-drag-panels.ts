/** Panels that take routed native file drags. */
export type DragPanels<T> = { explorer: T | null; chat: T | null };

/**
 * Moves a native drag from the panels it was over to the panels under the
 * pointer. An Explorer takes the drag before a chat. `left` holds the
 * panels that must get a "leave" event.
 */
export function moveDrag<T>(was: DragPanels<T>, hit: DragPanels<T>) {
  const now = {
    explorer: hit.explorer,
    chat: hit.explorer ? was.chat : hit.chat,
  };
  return {
    now,
    left: {
      explorer: was.explorer !== now.explorer ? was.explorer : null,
      chat: was.chat !== now.chat ? was.chat : null,
    },
  };
}

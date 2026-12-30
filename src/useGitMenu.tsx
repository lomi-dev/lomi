import { useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent } from "react";
import ContextMenu, { type ContextAction } from "./ContextMenu";

/** One context menu, opened from a button, a right click or the menu key. */
export default function useGitMenu() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    above?: number;
    label: string;
    actions: (ContextAction | null)[];
  }>();
  const show = (
    button: HTMLButtonElement,
    label: string,
    actions: (ContextAction | null)[],
    point?: { x: number; y: number },
  ) => {
    trigger.current = button;
    const { left, top, bottom } = button.getBoundingClientRect();
    setMenu({
      ...(point ?? { x: left, y: bottom + 4, above: top - 4 }),
      label,
      actions,
    });
  };
  const open = (
    event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
    label: string,
    actions: (ContextAction | null)[],
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget;
    const button =
      target instanceof HTMLButtonElement
        ? target
        : target.querySelector<HTMLButtonElement>("button")!;
    if (menu && event.type === "click" && trigger.current === button)
      return setMenu(undefined);
    show(
      button,
      label,
      actions,
      event.type === "contextmenu" && "clientX" in event
        ? { x: event.clientX, y: event.clientY }
        : undefined,
    );
  };
  /** Row handlers for a right click and the keyboard menu key. */
  const row = (label: string, actions: () => (ContextAction | null)[]) => ({
    onContextMenu: (event: MouseEvent<HTMLElement>) =>
      open(event, label, actions()),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (
        event.key === "ContextMenu" ||
        (event.shiftKey && event.key === "F10")
      )
        open(event, label, actions());
    },
  });
  return {
    open,
    show,
    row,
    isOpen: !!menu,
    view: menu && (
      <ContextMenu
        key={`${menu.label}:${menu.x}:${menu.y}`}
        {...menu}
        className="git-menu"
        showDescriptions
        trigger={trigger}
        onClose={() => setMenu(undefined)}
      />
    ),
  };
}

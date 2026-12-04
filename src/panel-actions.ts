import type { ActionId } from "./keybindings.ts";

/** Actions that only work while a panel of this type is active. */
const panelActions: Record<string, readonly ActionId[]> = {
  file: ["saveFile", "findFile", "goToLine", "toggleWordWrap"],
  terminal: [
    "searchTerminal",
    "commandInput",
    "commandBlocks",
    "copyTerminal",
    "pasteTerminal",
    "changeEnvironment",
  ],
  thread: ["focusChat", "chatModelPicker"],
};

export function actionFitsPanel(
  action: ActionId,
  panelType: string | undefined,
): boolean {
  return Object.entries(panelActions).every(
    ([type, actions]) => type === panelType || !actions.includes(action),
  );
}

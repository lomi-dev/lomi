import assert from "node:assert/strict";
import { test } from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { useExplorerDrop } from "./explorer-drop.ts";
import type { ExplorerFileDrag } from "./explorer-drop.ts";
import type { FileOperation } from "./explorer-model.ts";

// Minimal DOM stand-ins: one Explorer panel with one folder row, "src".
type Listener = (event: { detail: ExplorerFileDrag }) => void;
const listeners = new Map<string, Listener>();
const panel = {
  addEventListener: (type: string, listener: Listener) =>
    listeners.set(type, listener),
  removeEventListener: (type: string) => listeners.delete(type),
  querySelectorAll: () => [],
  contains: () => true,
};
const folder = {
  dataset: { explorerDirectory: "src" },
  closest: (selector: string) =>
    selector === "[data-explorer-directory]" ? folder : null,
  setAttribute: () => {},
  querySelector: () => null,
};
Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  document: { elementFromPoint: () => folder },
  window: {
    addEventListener: () => {},
    removeEventListener: () => {},
    HTMLIFrameElement: class {},
  },
});

const position = { x: 1, y: 1 };
const send = (detail: ExplorerFileDrag) =>
  act(() => listeners.get("explorer-file-drag")!({ detail }));

function render(busy: boolean, operations: FileOperation[]) {
  const errors: string[] = [];
  let finish = () => {};
  const options = {
    root: "/work/project",
    hidden: false,
    busy,
    onOperation: (_relative: string, operation: FileOperation) => {
      operations.push(operation);
      return new Promise<boolean>((resolve) => {
        finish = () => resolve(true);
      });
    },
    onMove: () => {},
    onExpand: () => {},
    onRefresh: () => {},
    onError: (message: string) => errors.push(message),
  };
  function Probe() {
    useExplorerDrop(options).panel.current = panel as never;
    return null;
  }
  const root = createRoot({
    nodeType: 1,
    tagName: "DIV",
    ownerDocument: null,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as never);
  act(() => root.render(createElement(Probe)));
  return { errors, finish: () => act(async () => finish()), root };
}

test("a drop during another file operation reports it", async () => {
  const operations: FileOperation[] = [];
  const view = render(false, operations);
  send({ type: "drop", position, paths: ["/Users/me/big-folder"] });
  assert.equal(operations.length, 1);

  send({ type: "over", position });
  send({ type: "drop", position, paths: ["/Users/me/notes.txt"] });
  send({
    type: "drop",
    position,
    source: { root: "/work/project", relative: "a.txt", isDirectory: false },
  });
  assert.equal(operations.length, 1);
  assert.deepEqual(view.errors, [
    "Another file operation is in progress.",
    "Another file operation is in progress.",
  ]);

  await view.finish();
  send({ type: "drop", position, paths: ["/Users/me/notes.txt"] });
  assert.equal(operations.length, 2);
  assert.equal(view.errors.length, 2);
  act(() => view.root.unmount());
});

test("a drop while an Explorer action runs reports it", () => {
  const operations: FileOperation[] = [];
  const view = render(true, operations);
  send({ type: "over", position });
  send({ type: "drop", position, paths: ["/Users/me/notes.txt"] });
  assert.equal(operations.length, 0);
  assert.deepEqual(view.errors, ["Another file operation is in progress."]);
  act(() => view.root.unmount());
});

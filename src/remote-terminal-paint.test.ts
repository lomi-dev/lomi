import assert from "node:assert/strict";
import test from "node:test";
import xterm from "@xterm/xterm";
import { GridPainter } from "./remote-terminal-paint.ts";
import type { Style } from "../../remote-web/src/terminal-grid-model.ts";

const { Terminal } = xterm as unknown as typeof import("@xterm/xterm");
type Grid = Parameters<GridPainter["paint"]>[0];
const plain: Style = {
  fg: { kind: "default" },
  bg: { kind: "default" },
  flags: 0,
  underlineStyle: 0,
  underlineColor: null,
  link: null,
};
const red: Style = { ...plain, fg: { kind: "indexed", index: 1 }, flags: 1 };
const row = (text: string, cols = 6, style = plain) => ({
  wrapped: false,
  cells: Array.from({ length: cols }, (_, x) => ({
    text: text[x] ?? " ",
    width: 1,
    style,
  })),
});
const grid = (lines: Grid["lines"], over: Partial<Grid> = {}): Grid => ({
  cols: 6,
  rows: 3,
  active: "normal",
  lines,
  baseY: Math.max(0, lines.length - 3),
  cursor: { x: 1, y: 2 },
  modes: {
    applicationCursorKeys: false,
    bracketedPaste: true,
    cursorVisible: true,
    bits: 4 | 32 | 128,
    mouseTracking: 0,
    mouseEncoding: 0,
  },
  title: "shell",
  cursorStyle: { shape: "block", blinking: false },
  colors: [],
  ...over,
});
const write = (t: InstanceType<typeof Terminal>, data: string) =>
  new Promise<void>((resolve) => t.write(data, resolve));
const text = (t: InstanceType<typeof Terminal>) => {
  const b = t.buffer.active;
  return Array.from({ length: b.length }, (_, y) =>
    b.getLine(y)!.translateToString(true),
  );
};

test("a first paint puts history in scrollback and the screen below it", async () => {
  const t = new Terminal({ cols: 6, rows: 3, allowProposedApi: true });
  const p = new GridPainter();
  await write(t, p.paint(grid(["h1", "h2", "a", "b", "c"].map((s) => row(s)))));
  assert.deepEqual(text(t), ["h1", "h2", "a", "b", "c"]);
  assert.equal(t.buffer.active.cursorY, 2);
  assert.equal(t.buffer.active.cursorX, 1);
  assert.equal(t.modes.bracketedPasteMode, true);
});

test("changed rows repaint and scrolled lines enter scrollback in order", async () => {
  const t = new Terminal({ cols: 6, rows: 3, allowProposedApi: true });
  const p = new GridPainter();
  const lines = ["a", "b", "c"].map((s) => row(s));
  await write(t, p.paint(grid(lines)));
  lines[1] = row("B!");
  lines[1].cells[0] = { ...lines[1].cells[0], style: red };
  const second = p.paint(grid(lines));
  assert.ok(!second.includes("a "), "unchanged rows are not repainted");
  await write(t, second);
  assert.deepEqual(text(t), ["a", "B!", "c"]);
  assert.equal(t.buffer.active.getLine(1)!.getCell(0)!.getFgColor(), 1);
  assert.equal(t.buffer.active.getLine(1)!.getCell(0)!.isBold() !== 0, true);
  // Five new lines: more than a screen scrolls between two paints.
  const next = [...lines, ...["d", "e", "f", "g", "h"].map((s) => row(s))];
  await write(t, p.paint(grid(next)));
  assert.deepEqual(text(t), ["a", "B!", "c", "d", "e", "f", "g", "h"]);
});

test("the alternate screen keeps the normal screen for the way back", async () => {
  const t = new Terminal({ cols: 6, rows: 3, allowProposedApi: true });
  const p = new GridPainter();
  const normal = ["a", "b", "c"].map((s) => row(s));
  await write(t, p.paint(grid(normal)));
  await write(
    t,
    p.paint(
      grid(
        ["vim", "", "~"].map((s) => row(s)),
        { active: "alternate" },
      ),
    ),
  );
  assert.equal(t.buffer.active.type, "alternate");
  assert.deepEqual(text(t), ["vim", "", "~"]);
  await write(t, p.paint(grid(normal)));
  assert.equal(t.buffer.active.type, "normal");
  assert.deepEqual(text(t), ["a", "b", "c"]);
});

test("cell text and titles never reach xterm as control sequences", async () => {
  const t = new Terminal({ cols: 6, rows: 3, allowProposedApi: true });
  let title = "";
  t.onTitleChange((value) => (title = value));
  const p = new GridPainter();
  const evil = row("x", 6);
  evil.cells[1] = { text: "\x1b[2J\x07", width: 1, style: plain };
  await write(
    t,
    p.paint(grid([row("a"), evil, row("c")], { title: "t\x1b]0;x\x07" })),
  );
  assert.deepEqual(text(t), ["a", "x[2J", "c"]);
  assert.equal(title, "t]0;x");
});

test("modes, mouse and palette follow the grid", async () => {
  const t = new Terminal({ cols: 6, rows: 3, allowProposedApi: true });
  const p = new GridPainter();
  const lines = ["a", "b", "c"].map((s) => row(s));
  await write(
    t,
    p.paint(
      grid(lines, {
        modes: {
          applicationCursorKeys: true,
          bracketedPaste: false,
          cursorVisible: false,
          bits: 1 | 2,
          mouseTracking: 3,
          mouseEncoding: 2,
        },
      }),
    ),
  );
  assert.equal(t.modes.applicationCursorKeysMode, true);
  assert.equal(t.modes.applicationKeypadMode, true);
  assert.equal(t.modes.bracketedPasteMode, false);
  assert.equal(t.modes.mouseTrackingMode, "drag");
  await write(t, p.paint(grid(lines)));
  assert.equal(t.modes.mouseTrackingMode, "none");
  assert.equal(t.modes.applicationCursorKeysMode, false);
});

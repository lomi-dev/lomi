import assert from "node:assert/strict";
import test from "node:test";
import {
  hostLayoutSignature,
  hostTabEntries,
  layoutSignature,
  localTabEntries,
} from "./shared-layout.ts";
import type { HostLayoutNode } from "./shared-layout.ts";

const pane = (terminal: string | null, live = true): HostLayoutNode => ({
  kind: "pane",
  sessionId: `s-${terminal}`,
  sessionEpoch: "e",
  terminal,
  live,
});

test("a Host tab lists each terminal with the one it follows", () => {
  const layout: HostLayoutNode = {
    kind: "split",
    axis: "vertical",
    first: {
      kind: "split",
      axis: "horizontal",
      first: pane("a"),
      second: pane("b"),
    },
    second: pane("c"),
  };
  assert.deepEqual(hostTabEntries(layout), [
    ["a", null, null],
    ["b", "a", "horizontal"],
    ["c", "b", "vertical"],
  ]);
  // A pane shown on no device here is named by its session; ended ones do not count.
  assert.deepEqual(
    hostTabEntries({
      kind: "split",
      axis: "horizontal",
      first: pane("a", false),
      second: pane(null),
    }),
    [["session:s-null", null, null]],
  );
});

test("the same tabs here and on the Host have one signature, whatever their order", () => {
  const local = localTabEntries([
    { id: "c", tabId: "2", tabName: "Logs" },
    { id: "a", tabId: "1", tabName: "Terminal" },
    { id: "b", tabId: "1", tabName: "Terminal", nextTo: "a", axis: "vertical" },
  ]);
  const host = hostLayoutSignature([
    {
      tabId: "x",
      name: "Terminal",
      layout: {
        kind: "split",
        axis: "vertical",
        first: pane("a"),
        second: pane("b"),
      },
    },
    { tabId: "y", name: "Logs", layout: pane("c") },
  ]);
  assert.equal(layoutSignature(local), host);
  // A renamed tab or a moved terminal differs.
  assert.notEqual(
    layoutSignature(
      localTabEntries([
        { id: "c", tabId: "2", tabName: "Logs 2" },
        { id: "a", tabId: "1", tabName: "Terminal" },
        {
          id: "b",
          tabId: "1",
          tabName: "Terminal",
          nextTo: "a",
          axis: "vertical",
        },
      ]),
    ),
    host,
  );
});

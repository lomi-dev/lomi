import assert from "node:assert/strict";
import { test } from "node:test";
import { moveDrag } from "./native-drag-panels.ts";

const none = { explorer: null, chat: null };

test("a native drag leaves a chat for a terminal or another chat", () => {
  assert.deepEqual(moveDrag({ explorer: null, chat: "chat" }, none), {
    now: none,
    left: { explorer: null, chat: "chat" },
  });
  assert.deepEqual(
    moveDrag({ explorer: null, chat: "a" }, { explorer: null, chat: "b" }),
    {
      now: { explorer: null, chat: "b" },
      left: { explorer: null, chat: "a" },
    },
  );
});

test("a native drag leaves an Explorer for a chat", () => {
  assert.deepEqual(
    moveDrag(
      { explorer: "files", chat: null },
      { explorer: null, chat: "chat" },
    ),
    {
      now: { explorer: null, chat: "chat" },
      left: { explorer: "files", chat: null },
    },
  );
});

test("a native drag leaves a chat for an Explorer", () => {
  assert.deepEqual(
    moveDrag(
      { explorer: null, chat: "chat" },
      { explorer: "files", chat: null },
    ),
    {
      now: { explorer: "files", chat: null },
      left: { explorer: null, chat: "chat" },
    },
  );
});

test("a native drag that stays over a panel leaves nothing", () => {
  assert.deepEqual(
    moveDrag(
      { explorer: "files", chat: null },
      { explorer: "files", chat: null },
    ),
    { now: { explorer: "files", chat: null }, left: none },
  );
  assert.deepEqual(
    moveDrag(
      { explorer: null, chat: "chat" },
      { explorer: null, chat: "chat" },
    ),
    { now: { explorer: null, chat: "chat" }, left: none },
  );
});

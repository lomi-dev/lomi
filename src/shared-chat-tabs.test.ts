import assert from "node:assert/strict";
import test from "node:test";
import { planChatTabs } from "./shared-chat-tabs.ts";

const m = (...entries: [string, string | null][]) => new Map(entries);

test("the first sync merges both sides", () => {
  const plan = planChatTabs(
    undefined,
    m(["a", null], ["b", "t1"]),
    m(["c", "t2"]),
  );
  assert.deepEqual(plan.open, [
    ["a", null],
    ["b", "t1"],
  ]);
  assert.deepEqual(plan.add, [["c", "t2"]]);
  assert.deepEqual([plan.close, plan.remove], [[], []]);
});

test("a tab missing on one side was closed there when the last sync had it", () => {
  const last = m(["a", null], ["b", null]);
  const plan = planChatTabs(last, m(["a", null]), m(["b", null], ["c", null]));
  assert.deepEqual(plan.close, ["b"]);
  assert.deepEqual(plan.add, [["c", null]]);
  const other = planChatTabs(last, m(["a", null], ["b", null]), m(["b", null]));
  assert.deepEqual(other.remove, ["a"]);
});

test("a first send binds and a Host binding is adopted", () => {
  const plan = planChatTabs(
    m(["a", null], ["b", null]),
    m(["a", "t1"], ["b", null]),
    m(["a", null], ["b", "t2"]),
  );
  assert.deepEqual(plan.bind, [["a", "t1"]]);
  assert.deepEqual(plan.set, [["b", "t2"]]);
});

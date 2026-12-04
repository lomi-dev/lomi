import assert from "node:assert/strict";
import test from "node:test";
import {
  blockApplicationClose,
  prepareApplicationClose,
} from "./application-close.ts";

test("a close blocker stops application close before the guards", async () => {
  const steps: string[] = [];
  const confirm = async () => {
    steps.push("confirm");
    return false;
  };
  const save = async () => {
    steps.push("save");
  };
  let dirty = true;
  const unblock = blockApplicationClose(() => {
    steps.push("blocker");
    return dirty;
  });
  assert.equal(await prepareApplicationClose(confirm, save), null);
  assert.deepEqual(steps, ["blocker"]);

  dirty = false;
  steps.length = 0;
  assert.equal(await prepareApplicationClose(confirm, save), null);
  assert.deepEqual(steps, ["blocker", "confirm"]);

  unblock();
  dirty = true;
  steps.length = 0;
  assert.equal(await prepareApplicationClose(confirm, save), null);
  assert.deepEqual(steps, ["confirm"]);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { authorizeRetryDelay } from "./remote-authorize-retry.ts";

test("authorize retries back off and stop after a bounded number of failures", () => {
  assert.equal(authorizeRetryDelay(1), 2_000);
  assert.ok(authorizeRetryDelay(3)! > authorizeRetryDelay(2)!);
  assert.equal(authorizeRetryDelay(7), undefined);
});

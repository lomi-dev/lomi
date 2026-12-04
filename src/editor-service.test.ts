import assert from "node:assert/strict";
import test from "node:test";
import {
  editorFileOperationsPaused,
  pauseEditorFileOperations,
  subscribeEditors,
} from "./editor-service.ts";

test("resuming file operations notifies editors once", async () => {
  const resume = await pauseEditorFileOperations();
  const paused: boolean[] = [];
  const unsubscribe = subscribeEditors(() =>
    paused.push(editorFileOperationsPaused()),
  );
  try {
    assert.equal(editorFileOperationsPaused(), true);
    resume();
    resume();
    assert.deepEqual(paused, [false]);
  } finally {
    unsubscribe();
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { dataUrl } from "./attachment-data-url.ts";

test("attachment previews are data URLs, never blob URLs", async () => {
  const url = await dataUrl(
    new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
  );
  assert.equal(url, "data:image/png;base64,AQID");
});

import assert from "node:assert/strict";
import test from "node:test";
import { hostLogoImage } from "./workspace-logo-sync.ts";

const url = (mime: string, bytes: number) =>
  `data:${mime};base64,${Buffer.alloc(bytes, 1).toString("base64")}`;

test("hostLogoImage maps allowed mimes and drops the rest", () => {
  assert.deepEqual(hostLogoImage(url("image/png", 3)), {
    mime: "image/png",
    data: "AQEB",
  });
  assert.equal(hostLogoImage(url("image/x-icon", 10))?.mime, "image/x-icon");
  assert.equal(hostLogoImage(url("image/gif", 3)), null);
  assert.equal(hostLogoImage("https://x/y.png"), null);
  assert.equal(hostLogoImage(undefined), null);
});

test("hostLogoImage enforces 128 KiB on decoded bytes", () => {
  assert.ok(hostLogoImage(url("image/png", 128 * 1024)));
  assert.equal(hostLogoImage(url("image/png", 128 * 1024 + 1)), null);
});

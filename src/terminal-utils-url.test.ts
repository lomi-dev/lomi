import assert from "node:assert/strict";
import { test } from "node:test";
import { openableUrl, oscLinkAllowed } from "./terminal-utils.ts";

test("links with an upper-case scheme open as http(s)", () => {
  assert.equal(
    openableUrl("HTTP://LOCALHOST:5173/A?Q=B"),
    "http://LOCALHOST:5173/A?Q=B",
  );
  assert.equal(openableUrl("Https://example.com/X"), "https://example.com/X");
  assert.equal(openableUrl("https://example.com/"), "https://example.com/");
  assert.equal(openableUrl("FILE:///etc/passwd"), "FILE:///etc/passwd");
  assert.equal(openableUrl("HTTPS:example.com"), "HTTPS:example.com");
  const ctrl = { ctrlKey: true, metaKey: false };
  assert.equal(oscLinkAllowed(ctrl, "HTTPS://example.com"), true);
  assert.equal(oscLinkAllowed(ctrl, "FILE:///etc/passwd"), false);
});

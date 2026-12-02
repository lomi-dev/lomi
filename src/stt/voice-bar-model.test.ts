import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  overlayOrientation,
  formatElapsed,
  splitPreviewText,
  WAVEBAR_PREVIEW_MAX_CHARS,
} from "./voice-bar-model.ts";

// ---------------------------------------------------------------------------
// overlayOrientation
// ---------------------------------------------------------------------------
describe("overlayOrientation", () => {
  it("returns horizontal for top", () =>
    assert.equal(overlayOrientation("top"), "horizontal"));
  it("returns horizontal for bottom", () =>
    assert.equal(overlayOrientation("bottom"), "horizontal"));
  it("returns vertical for left", () =>
    assert.equal(overlayOrientation("left"), "vertical"));
  it("returns vertical for right", () =>
    assert.equal(overlayOrientation("right"), "vertical"));
});

// ---------------------------------------------------------------------------
// formatElapsed
// ---------------------------------------------------------------------------
describe("formatElapsed", () => {
  it("formats 0 s", () => assert.equal(formatElapsed(0), "0:00"));
  it("formats 9 s", () => assert.equal(formatElapsed(9), "0:09"));
  it("formats 65 s (1 m 5 s)", () => assert.equal(formatElapsed(65), "1:05"));
  it("formats 300 s (5 m)", () => assert.equal(formatElapsed(300), "5:00"));
  it("formats 3661 s (> 1 h)", () =>
    assert.equal(formatElapsed(3661), "1:01:01"));
});

// ---------------------------------------------------------------------------
// splitPreviewText
// ---------------------------------------------------------------------------
describe("splitPreviewText", () => {
  it("returns null for null", () => assert.equal(splitPreviewText(null), null));
  it("returns null for undefined", () =>
    assert.equal(splitPreviewText(undefined), null));
  it("returns null when both text and tentative are whitespace-only", () =>
    assert.equal(splitPreviewText({ text: "  ", tentative: "  " }), null));
  it("returns null when both text and tentative are empty strings", () =>
    assert.equal(splitPreviewText({ text: "", tentative: "" }), null));

  it("handles text only (tentative empty)", () => {
    const r = splitPreviewText({ text: "hello world", tentative: "" });
    assert.deepEqual(r, {
      truncated: false,
      stable: "hello world",
      tentative: "",
    });
  });

  it("handles tentative only (text empty)", () => {
    const r = splitPreviewText({ text: "", tentative: "world" });
    assert.deepEqual(r, { truncated: false, stable: "", tentative: "world" });
  });

  it("handles both text and tentative (space separator)", () => {
    const r = splitPreviewText({ text: "hello", tentative: "world" });
    // joined = "hello world", tentative occupies last 5 chars → stable = "hello "
    assert.deepEqual(r, {
      truncated: false,
      stable: "hello ",
      tentative: "world",
    });
  });

  it("truncates when combined length exceeds maxChars", () => {
    // joined = 100 a's + " " + 50 b's = 151 chars; maxChars = 100 → cut = 51
    const r = splitPreviewText(
      { text: "a".repeat(100), tentative: "b".repeat(50) },
      100,
    );
    assert.ok(r !== null);
    assert.equal(r.truncated, true);
    assert.equal(r.stable.length + r.tentative.length, 100);
  });

  it("preserves full tentative when it fits within maxChars", () => {
    const r = splitPreviewText({ text: "short", tentative: "tail" }, 100);
    assert.ok(r !== null);
    assert.equal(r.tentative, "tail");
    assert.equal(r.truncated, false);
  });

  it("preserves partial tentative when text is very long (maxChars=30)", () => {
    // joined = 150 x's + " " + 20 y's = 171; cut = 141; stableEnd = 151
    // stable = 10 chars (9 x's + " "), tentative = 20 y's; total = 30
    const r = splitPreviewText(
      { text: "x".repeat(150), tentative: "y".repeat(20) },
      30,
    );
    assert.ok(r !== null);
    assert.equal(r.truncated, true);
    assert.equal(r.tentative, "y".repeat(20));
    assert.equal(r.stable.length + r.tentative.length, 30);
  });

  it("uses WAVEBAR_PREVIEW_MAX_CHARS as default maxChars", () => {
    const short = splitPreviewText({ text: "a", tentative: "" });
    assert.ok(short !== null && !short.truncated);

    const long = splitPreviewText({
      text: "a".repeat(WAVEBAR_PREVIEW_MAX_CHARS + 50),
      tentative: "",
    });
    assert.ok(long !== null && long.truncated);
  });
});

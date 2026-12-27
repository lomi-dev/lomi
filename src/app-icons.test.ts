import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file: string) =>
  readFileSync(new URL(`../src-tauri/${file}`, import.meta.url));

// Tauri uses only the first image for the running window and the tray, so a small
// one there is stretched and blurred on the taskbar.
test("the first Windows and Linux icons are large enough", () => {
  const ico = read("icons/icon.ico");
  const image = ico.subarray(ico.readUInt32LE(6 + 12));
  assert.equal(image.toString("latin1", 1, 4), "PNG");
  assert.equal(image.readUInt32BE(16), 48);

  const { icon } = JSON.parse(read("tauri.conf.json").toString()).bundle;
  const first = icon.find((file: string) => file.endsWith(".png"));
  assert.equal(read(first).readUInt32BE(16), 128);
});

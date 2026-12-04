import assert from "node:assert/strict";
import test from "node:test";
import { syncSettingsSheet } from "./settings-sheet.ts";

function dialog(name: string, calls: string[], open = false) {
  return {
    open,
    showModal() {
      this.open = true;
      calls.push(`show ${name}`);
    },
    close() {
      this.open = false;
      calls.push(`close ${name}`);
    },
  };
}

function sheet(calls: string[], open: boolean, children: string[]) {
  const inner = children.map((name) => dialog(name, calls, open));
  return {
    ...dialog("settings", calls, open),
    inner,
    querySelectorAll: () => inner,
  };
}

test("closing Settings closes the dialogs its pages opened", () => {
  const calls: string[] = [];
  const settings = sheet(calls, true, ["editor", "discard"]);
  syncSettingsSheet(settings, false);
  assert.deepEqual(calls, ["close discard", "close editor", "close settings"]);
  assert.equal(
    settings.inner.some((child) => child.open),
    false,
  );
});

test("opening Settings again shows those dialogs above it in order", () => {
  const calls: string[] = [];
  const settings = sheet(calls, false, ["editor", "discard"]);
  syncSettingsSheet(settings, true);
  assert.deepEqual(calls, ["show settings", "show editor", "show discard"]);
});

test("Settings already in the wanted state is left alone", () => {
  const calls: string[] = [];
  syncSettingsSheet(sheet(calls, true, ["editor"]), true);
  syncSettingsSheet(sheet(calls, false, ["editor"]), false);
  assert.deepEqual(calls, []);
});

import test from "node:test";
import assert from "node:assert/strict";

const store = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  },
  configurable: true,
});

const prefs = await import("./stt-preferences.ts");

test("voice bar defaults to enabled at top center and persists updates", () => {
  assert.equal(prefs.voiceBarEnabled(), true);
  assert.equal(prefs.voiceBarPosition(), "top");

  let notifications = 0;
  const unsub = prefs.subscribeChosenModel(() => {
    notifications += 1;
  });

  prefs.setVoiceBarEnabled(false);
  assert.equal(prefs.voiceBarEnabled(), false);
  assert.equal(store.get("lomi.stt.voiceBar"), "off");

  prefs.setVoiceBarEnabled(true);
  assert.equal(prefs.voiceBarEnabled(), true);
  assert.equal(store.get("lomi.stt.voiceBar"), "on");

  for (const pos of ["bottom", "left", "right", "top"] as const) {
    prefs.setVoiceBarPosition(pos);
    assert.equal(prefs.voiceBarPosition(), pos);
    assert.equal(store.get("lomi.stt.voiceBarPosition"), pos);
  }

  unsub();
  assert.equal(notifications, 6);
});

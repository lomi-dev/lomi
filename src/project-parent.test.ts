import assert from "node:assert/strict";
import test from "node:test";

// The module keeps the location in webview storage.
const store = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  },
});
const parent = await import("./project-parent.ts");

test("a saved location reaches subscribers until they leave", () => {
  store.clear();
  const seen: (string | null)[] = [];
  const leave = parent.subscribeParent(() =>
    seen.push(parent.rememberedParent()),
  );
  parent.rememberParent("/Users/me/work");
  assert.equal(store.get(parent.PARENT_KEY), "/Users/me/work");
  assert.deepEqual(seen, ["/Users/me/work"]);
  leave();
  parent.rememberParent("/Users/me/clones");
  assert.deepEqual(seen, ["/Users/me/work"]);
  assert.equal(parent.rememberedParent(), "/Users/me/clones");
});

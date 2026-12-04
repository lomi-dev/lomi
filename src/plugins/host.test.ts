import assert from "node:assert/strict";
import test from "node:test";
import { PluginHost, type PluginCatalog } from "./host.ts";

const manifest = {
  schemaVersion: 1,
  hostApi: 1,
  id: "acme.board",
  name: "Board",
  version: "1.0.0",
  description: "A board view.",
  entry: "index.js",
  contributes: {
    views: [
      {
        id: "acme.board.view",
        title: "Board",
        placement: "central",
        multiple: false,
        stateVersion: 1,
      },
    ],
  },
} as const;

const catalog = (
  enabled = true,
  options: { error?: string; safeMode?: boolean } = {},
): PluginCatalog => ({
  directory: "/plugins",
  safeMode: options.safeMode ?? false,
  entries: [
    {
      id: "acme.board",
      revision: "r1",
      source: "local",
      enabled,
      trustedRevision: "r1",
      manifest: structuredClone(manifest) as never,
      error: options.error ?? null,
      restartRequired: false,
      evaluated: false,
    },
  ],
});

async function failedHost() {
  const host = new PluginHost({
    prepare: async () => structuredClone(manifest) as never,
    import: async () => ({
      activate() {
        throw new Error("cannot reach the board server");
      },
    }),
    css: async () => () => {},
    url: () => "",
  });
  await host.discover(catalog());
  await assert.rejects(host.activate("acme.board"));
  return host;
}

const failed = {
  phase: "failed",
  evaluated: true,
  error: "activation: cannot reach the board server",
};

test("a reload keeps a failed activation and its error", async () => {
  const host = await failedHost();
  assert.deepEqual(host.statuses.get("acme.board"), failed);
  await host.discover(catalog());
  assert.deepEqual(host.statuses.get("acme.board"), failed);
});

test("disable, safe startup and an invalid package clear the failure", async () => {
  for (const [next, phase] of [
    [catalog(false), "disabled"],
    [catalog(true, { safeMode: true }), "disabled"],
    [catalog(true, { error: "Invalid plugin version." }), "incompatible"],
  ] as const) {
    const host = await failedHost();
    await host.discover(next);
    assert.equal(host.statuses.get("acme.board")?.phase, phase);
  }
  const host = await failedHost();
  await host.discover({ ...catalog(), entries: [] });
  assert.equal(host.statuses.has("acme.board"), false);
});

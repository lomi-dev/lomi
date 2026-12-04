import assert from "node:assert/strict";
import test from "node:test";
import type { PluginEntry } from "./host.ts";
import { visiblePlugins } from "./plugin-list.ts";

const plugin = (
  id: string,
  name: string,
  manifest: Partial<NonNullable<PluginEntry["manifest"]>>,
  enabled = false,
): PluginEntry => ({
  id,
  revision: "r1",
  source: `/packages/${id}`,
  enabled,
  trustedRevision: enabled ? "r1" : null,
  manifest: {
    schemaVersion: 1,
    hostApi: 1,
    id,
    name,
    version: "1.0.0",
    ...manifest,
  } as NonNullable<PluginEntry["manifest"]>,
  error: null,
  restartRequired: false,
  evaluated: enabled,
});
const tools = plugin(
  "acme.tools",
  "Acme Tools",
  {
    entry: "index.js",
    contributes: {
      commands: [
        { id: "acme.tools.hello", label: "Hello", description: "Say hello." },
      ],
    },
  },
  true,
);
const night = plugin("acme.night", "Acme Night Themes", {
  contributes: { themes: [{ id: "acme.night.dark", path: "dark" }] },
});
const names = (entries: PluginEntry[]) => entries.map((entry) => entry.id);

test("theme-only packages stay listed so they can be uninstalled", () => {
  assert.deepEqual(names(visiblePlugins([tools, night], "", "all", "all")), [
    "acme.night",
    "acme.tools",
  ]);
  assert.deepEqual(names(visiblePlugins([night], "night", "all", "all")), [
    "acme.night",
  ]);
});

test("a package without code is neither enabled nor disabled", () => {
  assert.deepEqual(
    names(visiblePlugins([tools, night], "", "enabled", "all")),
    ["acme.tools"],
  );
  assert.deepEqual(
    names(visiblePlugins([tools, night], "", "disabled", "all")),
    [],
  );
});

test("the Themes type finds packages that bring themes", () => {
  assert.deepEqual(names(visiblePlugins([tools, night], "", "all", "themes")), [
    "acme.night",
  ]);
});

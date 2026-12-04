import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownTarget } from "./markdown.ts";

const file = (href: string, relative: string) => {
  const target = markdownTarget(href, relative);
  return target?.kind === "file" ? target.value : target;
};

test("markdown links resolve to files inside the project", () => {
  for (const [href, relative, expected] of [
    ["docs/a.md", "README.md", "docs/a.md"],
    ["./a.md?raw=1#part", "README.md", "a.md"],
    ["../README.md", "docs/a.md", "README.md"],
    ["%2e%2E/img/logo.png", "docs/a.md", "img/logo.png"],
    ["../b.md", "docs\\deep\\a.md", "docs/b.md"],
    ["x/../../project/b.md", "docs/a.md", "project/b.md"],
    ["b.md", "my docs/100%/a.md", "my docs/100%/b.md"],
    ["два%20слова.md", "документы/a.md", "документы/два слова.md"],
    ["/guide/b.md", "docs/a.md", "guide/b.md"],
    ["/", "docs/a.md", null],
    ["//example.com/b.md", "docs/a.md", null],
    ["/\\example.com/b.md", "docs/a.md", null],
    ["C:/b.md", "README.md", null],
  ] as const)
    assert.equal(file(href, relative), expected, `${href} in ${relative}`);
});

test("markdown links that leave the project have no target", () => {
  for (const [href, relative] of [
    ["../README.md", "README.md"],
    ["../../LICENSE", "README.md"],
    ["../../README.md", "docs/a.md"],
    ["../../README.md", "docs\\a.md"],
    ["../logo.png?raw=1#part", "README.md"],
    ["../два%20слова.md", "README.md"],
    ["%2e%2E/README.md", "README.md"],
    [".%2e/README.md", "README.md"],
    ["..\\README.md", "README.md"],
    ["docs/../../README.md", "README.md"],
    ["/../README.md", "docs/a.md"],
    ["../project/README.md", "README.md"],
    ["../_/README.md", "README.md"],
    [`../${"_".repeat(13)}/README.md`, "README.md"],
  ] as const)
    assert.equal(file(href, relative), null, `${href} in ${relative}`);
});

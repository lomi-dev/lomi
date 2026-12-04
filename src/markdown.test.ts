import assert from "node:assert/strict";
import test from "node:test";
import { joinedMarkdownHeadingId, markdownHeadingId } from "./markdown.ts";

const ids = (make: typeof markdownHeadingId, titles: string[]) => {
  const used = new Set<string>();
  return titles.map((title) => make(title, used));
};

test("heading IDs follow GitHub", () => {
  const cases = {
    "Plain title": "plain-title",
    "Install & Setup": "install--setup",
    "macOS / Linux": "macos--linux",
    "Usage — Tips": "usage--tips",
    "(Lead) trail!": "lead-trail",
    "snake_case name": "snake_case-name",
    "🚀 Launch": "-launch",
    "⚙️ Config": "️-config",
    "Установка и запуск": "установка-и-запуск",
    "हिन्दी गाइड": "हिन्दी-गाइड",
    "½ cup": "-cup",
    "🚀": "section",
  };
  for (const [title, id] of Object.entries(cases))
    assert.equal(markdownHeadingId(title, new Set()), id);
  assert.deepEqual(ids(markdownHeadingId, ["A & B", "A & B", "Same", "Same"]), [
    "a--b",
    "a--b-1",
    "same",
    "same-1",
  ]);
});

test("the joined heading IDs stay available for existing links", () => {
  assert.deepEqual(
    ids(joinedMarkdownHeadingId, ["A & B", "A B", "⚙️ Config", "½ cup"]),
    ["a-b", "a-b-1", "-config", "½-cup"],
  );
});

import assert from "node:assert/strict";
import test from "node:test";
import { slashQuery } from "./commands.ts";
import {
  docToText,
  lastPillEnd,
  textToDoc,
  type DocNode,
} from "./composer-doc.ts";
import { mentionQuery } from "./mentions.ts";

const p = (...content: DocNode[]): DocNode => ({ type: "paragraph", content });
const text = (value: string): DocNode => ({ type: "text", text: value });

test("textToDoc and docToText round-trip plain text", () => {
  for (const sample of ["", "one", "a\nb", "a\n\nb\n", "\n"])
    assert.equal(docToText(textToDoc(sample)), sample);
});

test("hard breaks and paragraphs both serialize to newlines", () => {
  const doc: DocNode = {
    type: "doc",
    content: [p(text("a"), { type: "hardBreak" }, text("b")), p(text("c"))],
  };
  assert.equal(docToText(doc), "a\nb\nc");
});

test("pills serialize like the popups insert them", () => {
  const doc: DocNode = {
    type: "doc",
    content: [
      p(
        { type: "slashCommand", attrs: { name: "new" } },
        text(" "),
        { type: "fileMention", attrs: { path: "src/a.ts" } },
        text(" "),
        { type: "fileMention", attrs: { path: "my dir/b.ts" } },
        text(" "),
      ),
    ],
  };
  assert.equal(docToText(doc), "/new @src/a.ts @`my dir/b.ts` ");
});

test("lastPillEnd is the offset after the last pill", () => {
  assert.equal(lastPillEnd(textToDoc("see @app")), 0);
  const doc: DocNode = {
    type: "doc",
    content: [
      p(text("see ")),
      p(
        { type: "fileMention", attrs: { path: "my dir/b.ts" } },
        { type: "hardBreak" },
        { type: "fileMention", attrs: { path: "src/a.ts" } },
        text(" now"),
      ),
    ],
  };
  assert.equal(lastPillEnd(doc), docToText(doc).length - " now".length);
});

test("a chosen pill is not a typed token", () => {
  const pills: DocNode[] = [
    { type: "fileMention", attrs: { path: "src/a.ts" } },
    { type: "slashCommand", attrs: { name: "new" } },
  ];
  const queries = (...content: DocNode[]) => {
    const doc: DocNode = { type: "doc", content: [p(...content)] };
    const draft = docToText(doc);
    const from = lastPillEnd(doc);
    return {
      mention: mentionQuery(draft, draft.length, from)?.query ?? null,
      slash: slashQuery(draft, draft.length, from),
    };
  };
  for (const pill of pills)
    for (const after of ["", "x"])
      assert.deepEqual(queries(pill, text(after)), {
        mention: null,
        slash: null,
      });
  assert.equal(queries(pills[0], text(" @b")).mention, "b");
  assert.equal(queries(pills[0], text("@b")).mention, null);
  assert.equal(queries(text("@b")).mention, "b");
  assert.equal(queries(text("/co")).slash, "co");
});

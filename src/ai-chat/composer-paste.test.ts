import assert from "node:assert/strict";
import test from "node:test";
import { pastedImages, type PasteData } from "./composer-paste.ts";

const png = (name = "image.png") => new File([], name, { type: "image/png" });
const paste = (
  files: File[],
  types: Record<string, string> = {},
): PasteData => ({
  files,
  getData: (format) => types[format] ?? "",
});

test("pasted images are attached and other files are not", () => {
  const shot = png();
  const photo = png("photo.png");
  assert.deepEqual(pastedImages(paste([shot])), [shot]);
  assert.deepEqual(
    pastedImages(paste([photo], { "text/plain": "photo.png" })),
    [photo],
  );
  assert.deepEqual(
    pastedImages(
      paste([shot], { "text/html": "<img src='https://x.test/a.png'>" }),
    ),
    [shot],
  );
  assert.deepEqual(
    pastedImages(paste([new File([], "a.pdf", { type: "application/pdf" })])),
    [],
  );
  assert.deepEqual(pastedImages(paste([], { "text/plain": "text" })), []);
});

test("cells copied from a spreadsheet paste as text, not as a picture", () => {
  const excel = {
    "text/plain": "Item\tPrice\r\nTea\t4\r\n",
    "text/html":
      "<html xmlns:x='urn:schemas-microsoft-com:office:excel'><body>" +
      "<table><tr><td>Item</td><td>Price</td></tr></table></body></html>",
    "text/rtf": "{\\rtf1}",
  };
  assert.deepEqual(pastedImages(paste([png()], excel)), []);
  // A table without any text keeps its picture.
  const empty = { ...excel, "text/plain": " \r\n" };
  assert.equal(pastedImages(paste([png()], empty)).length, 1);
});

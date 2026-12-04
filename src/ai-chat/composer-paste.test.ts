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

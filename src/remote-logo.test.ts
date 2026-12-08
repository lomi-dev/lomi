import assert from "node:assert/strict";
import test from "node:test";
import {
  remoteLogoHash,
  remoteLogoImage,
  remoteLogoUrl,
} from "./remote-logo.ts";

const image = { image: { sha256: "a".repeat(64), mime: "image/png", size: 3 } };

test("remote logos choose a url, a hash or nothing", () => {
  assert.equal(
    remoteLogoUrl({ github: { owner: "acme" } }),
    "https://github.com/acme.png?size=64",
  );
  assert.equal(remoteLogoUrl(image), undefined);
  assert.equal(remoteLogoHash(image), "a".repeat(64));
  assert.equal(remoteLogoHash({ github: { owner: "acme" } }), undefined);
  assert.equal(remoteLogoUrl(undefined), undefined);
  assert.equal(remoteLogoHash(null), undefined);
});

test("remoteLogoImage fetches once per hash and retries failures", async () => {
  let calls = 0;
  const ok = () => {
    calls++;
    return Promise.resolve({ mime: "image/png", data: "AQEB" });
  };
  assert.equal(await remoteLogoImage("h1", ok), "data:image/png;base64,AQEB");
  await remoteLogoImage("h1", ok);
  assert.equal(calls, 1);
  await assert.rejects(
    remoteLogoImage("h2", () => Promise.reject(new Error("x"))),
  );
  assert.equal(await remoteLogoImage("h2", ok), "data:image/png;base64,AQEB");
  assert.equal(calls, 2);
});

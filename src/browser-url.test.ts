import assert from "node:assert/strict";
import { test } from "node:test";
import { browserAddress } from "./browser-url.ts";

const search = (text: string) =>
  `https://duckduckgo.com/?q=${encodeURIComponent(text)}`;

test("text with spaces is searched even when it starts like an address", () => {
  for (const text of [
    "how to center a div",
    "TypeError: x is not a function",
    "site:github.com lomi",
    "http: the protocol",
    "error:\tcannot borrow",
    "javascript: alert(1)",
    "javascript:\nalert(1)",
    "data:text/html,<b>a b</b>",
    "localhost: connection refused",
    "localhost:3000 refused",
    "127.0.0.1: connection refused",
  ])
    assert.equal(browserAddress(text), new URL(search(text)).href, text);
});

test("addresses still open", () => {
  for (const [text, url] of [
    ["https://example.com/a b", "https://example.com/a%20b"],
    ["HTTPS:example.com/a b", "https://example.com/a%20b"],
    ["example.com", "https://example.com/"],
    ["example.com:8080/a b", "http://example.com:8080/a%20b"],
    ["localhost", "http://localhost/"],
    ["localhost:3000", "http://localhost:3000/"],
    ["localhost:3000/a b", "http://localhost:3000/a%20b"],
    ["localhost:3000?q=a b", "http://localhost:3000/?q=a%20b"],
    ["127.0.0.1:5173/#a", "http://127.0.0.1:5173/#a"],
    ["[::1]:3000", "http://[::1]:3000/"],
    ["about:blank", "about:blank"],
  ])
    assert.equal(browserAddress(text), url, text);
});

test("unsafe addresses are refused", () => {
  for (const text of [
    "javascript:alert(1)",
    "data:text/html,x",
    "file:///etc/hosts",
    "file:///tmp/a b",
    "postgres://user:secret@host/a b",
    "mailto:a@example.com",
    "https://user:secret@example.com/a b",
    "https: //user:secret@example.com/",
    "https:\t//user:secret@example.com/",
    "http://tauri.localhost/a b",
  ])
    assert.throws(() => browserAddress(text), /HTTP or HTTPS/, text);
});

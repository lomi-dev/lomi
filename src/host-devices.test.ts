import assert from "node:assert/strict";
import test from "node:test";
import { deviceErrorText, validApprovalCode } from "./host-devices.ts";

test("only six digits are an approval code", () => {
  assert.equal(validApprovalCode("123456"), true);
  for (const bad of ["12345", "1234567", "12345a", " 12345", ""])
    assert.equal(validApprovalCode(bad), false);
});

test("Host refusals have a readable text and unknown ones fall back", () => {
  assert.match(deviceErrorText("NOTHING_WAITING"), /No device is waiting/);
  assert.match(deviceErrorText("LOCKED"), /Too many/);
  assert.match(deviceErrorText(new Error("x")), /did not answer/);
});

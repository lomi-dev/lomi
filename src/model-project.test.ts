import assert from "node:assert/strict";
import test from "node:test";
import { newProject, projectForPath } from "./model.ts";

test("projectForPath keeps a saved project after its real path changes", () => {
  const saved = newProject("/code/Proj", "sh");
  const other = newProject("/code/other", "sh");
  // validate_directory returns /code/proj after a case-only rename.
  assert.equal(
    projectForPath([other, saved], "/code/proj", "/code/Proj"),
    saved,
  );
  // A project added for the real path before the fix stays reachable.
  const twin = newProject("/code/proj", "sh");
  assert.equal(
    projectForPath([twin, saved], "/code/proj", "/code/Proj"),
    saved,
  );
  assert.equal(projectForPath([twin, saved], "/code/proj", "/code/proj"), twin);
  // A picked folder still matches a project by its real path.
  assert.equal(
    projectForPath([saved, other], "/code/other", "/link/other"),
    other,
  );
  assert.equal(projectForPath([saved], "/code/new", "/code/new"), undefined);
});

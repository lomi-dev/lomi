import assert from "node:assert/strict";
import test from "node:test";
import { moveAgentPanel } from "./agent-layout.ts";
import { addWorkspace, newProject, newSession, newTab } from "./model.ts";

const twoWorkspaces = () => {
  const project = newProject("/p", "sh");
  const session = addWorkspace(
    { ...newSession(), projects: [project], activeProjectId: project.id },
    "/p",
    "sh",
    "B",
  );
  const [a, b] = session.projects[0].workspaces;
  return { session, project, a, b };
};
const transfer = (tabId: string, targetWorkspaceId: string) => ({
  type: "transfer_tab" as const,
  tabId,
  targetWorkspaceId,
  beforeTabId: null,
});

test("transfer_tab refuses to move a workspace's only tab", () => {
  const { session, project, a, b } = twoWorkspaces();
  assert.equal(a.tabs.length, 1);
  assert.throws(
    () =>
      moveAgentPanel(
        session,
        project.id,
        a.id,
        transfer(a.tabs[0].id, b.id),
        null,
      ),
    /TARGET_NOT_FOUND/,
  );
});

test("transfer_tab moves one of several tabs", () => {
  const { session, project, a, b } = twoWorkspaces();
  const extra = newTab("/p", "sh");
  const before = {
    ...session,
    projects: [
      {
        ...session.projects[0],
        workspaces: [{ ...a, tabs: [...a.tabs, extra] }, b],
      },
    ],
  };
  const after = moveAgentPanel(
    before,
    project.id,
    a.id,
    transfer(extra.id, b.id),
    null,
  );
  const [left, right] = after.projects[0].workspaces;
  assert.deepEqual(
    left.tabs.map((t) => t.id),
    [a.tabs[0].id],
  );
  assert.deepEqual(
    right.tabs.map((t) => t.id),
    [...b.tabs.map((t) => t.id), extra.id],
  );
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  addWorkspace,
  newSession,
  openCommitTab,
  openDiffTab,
  updateTab,
  type Session,
} from "./model.ts";

const markAgent = (session: Session) => {
  const workspace = session.projects[0].workspaces[0];
  return updateTab(session, workspace.activeTabId!, (tab) =>
    tab.type === "diff" || tab.type === "commit"
      ? { ...tab, agentGit: true }
      : tab,
  );
};
const active = (session: Session) => {
  const workspace = session.projects[0].workspaces[0];
  return workspace.tabs.find((tab) => tab.id === workspace.activeTabId)!;
};

for (const [kind, open] of [
  [
    "diff",
    (s: Session, id: string, agent?: boolean) =>
      openDiffTab(s, id, "/w", "src/a.ts", false, agent),
  ],
  [
    "commit",
    (s: Session, id: string, agent?: boolean) =>
      openCommitTab(s, id, "/w", "c".repeat(40), "ccccccc", agent),
  ],
] as const)
  test(`agent and user ${kind} tabs are never reused for each other`, () => {
    let session = addWorkspace(newSession(), "/w", "sh", "w");
    const id = session.projects[0].workspaces[0].id;

    session = open(session, id);
    const user = active(session);
    const userOnly = session;
    session = markAgent(open(session, id, true));
    const agent = active(session);
    assert.notEqual(agent.id, user.id);
    assert.ok(!("agentGit" in user));

    assert.equal(active(open(session, id)).id, user.id);
    assert.equal(active(open(session, id, true)).id, agent.id);

    const reopened = active(open(markAgent(userOnly), id));
    assert.notEqual(reopened.id, user.id);
    assert.ok(!("agentGit" in reopened));
  });

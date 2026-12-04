import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fileTabs,
  findFileTab,
  mergeTabs,
  newFileTab,
  newProject,
  newSession,
  openFileTab,
  type Session,
} from "./model.ts";

const session = (path: string): Session => {
  const project = newProject(path, "sh");
  return { ...newSession(), projects: [project], activeProjectId: project.id };
};
const workspaceOf = (state: Session) => state.projects[0].workspaces[0];
const open = (
  state: Session,
  root: string,
  relative: string,
  sameRoot?: boolean,
) => openFileTab(state, workspaceOf(state).id, root, relative, sameRoot);

test("a file opened from the project and the Git root has one tab", () => {
  for (const [project, relative, gitRoot, gitRelative] of [
    ["/repo/packages/foo", "a.ts", "/repo", "packages/foo/a.ts"],
    ["/repo", "nested/a.ts", "/repo/nested", "a.ts"],
    ["\\\\?\\C:\\repo\\foo", "src\\a.ts", "C:/repo", "foo\\src\\a.ts"],
    ["\\\\?\\UNC\\server\\share\\foo", "a.ts", "//server/share", "foo\\a.ts"],
  ]) {
    for (const [first, second] of [
      [
        [project, relative],
        [gitRoot, gitRelative],
      ],
      [
        [gitRoot, gitRelative],
        [project, relative],
      ],
    ]) {
      const one = open(session(project), first[0], first[1]);
      const id = fileTabs(one)[0].id;
      const two = open(one, second[0], second[1]);
      assert.deepEqual(
        fileTabs(two).map((file) => file.id),
        [id],
      );
      assert.equal(workspaceOf(two).activeTabId, id);
      assert.equal(findFileTab(workspaceOf(two), second[0], second[1])?.id, id);
    }
  }
});

test("a file inside a terminal layout is focused from the Git root", () => {
  const opened = open(session("/repo/foo"), "/repo/foo", "a.ts");
  const terminal = workspaceOf(opened).tabs[0].id;
  const id = fileTabs(opened)[0].id;
  const merged = mergeTabs(workspaceOf(opened), id, terminal, "right", {
    width: 2000,
    height: 1200,
  });
  const state = {
    ...opened,
    projects: [{ ...opened.projects[0], workspaces: [merged] }],
  };
  const next = open(state, "/repo", "foo/a.ts");
  assert.equal(fileTabs(next).length, 1);
  const tab = workspaceOf(next).tabs[0];
  assert.equal(tab.type === "terminal" && tab.activePaneId, id);
});

test("other files, letter case and untitled tabs stay separate", () => {
  let state = session("/repo/foo");
  const workspace = workspaceOf(state);
  state = {
    ...state,
    projects: [
      {
        ...state.projects[0],
        workspaces: [
          { ...workspace, tabs: [...workspace.tabs, newFileTab(state)] },
        ],
      },
    ],
  };
  state = open(state, "/repo/foo", "a.ts");
  state = open(state, "/repo", "a.ts");
  state = open(state, "/repo", "foo/A.ts");
  state = open(state, "/repo", "foo\\a.ts");
  assert.equal(fileTabs(state).length, 5);
});

test("an agent gets a tab with the project root, and each root keeps its own", () => {
  const git = open(session("/repo/foo"), "/repo", "foo/a.ts");
  const both = open(git, "/repo/foo", "a.ts", true);
  const [gitTab, projectTab] = fileTabs(both);
  assert.deepEqual(
    [projectTab.root, projectTab.relative],
    ["/repo/foo", "a.ts"],
  );
  assert.equal(
    workspaceOf(open(both, "/repo", "foo/a.ts")).activeTabId,
    gitTab.id,
  );
  assert.equal(
    workspaceOf(open(both, "/repo/foo", "a.ts")).activeTabId,
    projectTab.id,
  );
});

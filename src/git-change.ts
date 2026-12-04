import type { GitChange } from "./api";

// Porcelain v1 lists merge conflicts as DD, AU, UD, UA, DU, AA and UU. Their index
// letters do not mean staged: unstaging runs `git restore --staged`, which drops
// the conflict and keeps our side. They stay in the unstaged list, where staging
// runs `git add` and marks them resolved, as Git does.
const isUnmerged = ({ index, worktree }: GitChange) =>
  index === "U" ||
  worktree === "U" ||
  (index === worktree && (index === "A" || index === "D"));

export const isStaged = (change: GitChange) =>
  ![" ", "?", "!"].includes(change.index) && !isUnmerged(change);

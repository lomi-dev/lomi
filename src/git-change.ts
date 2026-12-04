import type { GitChange } from "./api";

export const isStaged = (change: GitChange) =>
  ![" ", "?", "!"].includes(change.index);

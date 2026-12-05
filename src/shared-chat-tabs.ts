/** Three-way comparison of a shared workspace's standalone chat tabs here and on the Host. */

/** Chat tabs by tab id: the thread each shows, or null before its first send. */
export type ChatTabMap = ReadonlyMap<string, string | null>;
export type ChatTabPlan = {
  /** Host calls: open (with the thread, if bound), bind, close. */
  open: [string, string | null][];
  bind: [string, string][];
  close: string[];
  /** Local changes: add a tab, remove a tab, set a tab's thread. */
  add: [string, string | null][];
  remove: string[];
  set: [string, string][];
};

/**
 * `last` is the state both sides had after the previous sync (undefined: none, so the
 * union of both sides is kept). A tab missing on one side was added on the other unless
 * `last` had it, which means it was closed there. Threads only ever go from null to bound;
 * when both sides are bound differently the Host wins.
 */
export function planChatTabs(
  last: ChatTabMap | undefined,
  local: ChatTabMap,
  host: ChatTabMap,
): ChatTabPlan {
  const plan: ChatTabPlan = {
    open: [],
    bind: [],
    close: [],
    add: [],
    remove: [],
    set: [],
  };
  for (const [id, thread] of local) {
    if (!host.has(id)) {
      if (last?.has(id)) plan.remove.push(id);
      else plan.open.push([id, thread]);
    } else if (thread !== host.get(id)) {
      const hostThread = host.get(id)!;
      if (hostThread === null) plan.bind.push([id, thread!]);
      else plan.set.push([id, hostThread]);
    }
  }
  for (const [id, thread] of host)
    if (!local.has(id)) {
      if (last?.has(id)) plan.close.push(id);
      else plan.add.push([id, thread]);
    }
  return plan;
}

/** The embedded Host's pair (`PairStatus`, pairing.md §10), as far as this app reads it. */
export interface HostPairStatus {
  pair: {
    me: { name: string };
    partner: { name: string };
    /** This desktop → partner; set while it shares to the partner. */
    outgoing: { preset: string; capabilities: string[] } | null;
  } | null;
  code: unknown;
}

/**
 * The embedded Host lifecycle (R7): it shares while signed in and the pair has access from this
 * desktop to the partner, every open workspace then shared and every closed one unshared. It
 * stops when that ends, unless Settings → Remote is showing a pairing code. A Host that Settings
 * started for another pairing action without sharing is left running.
 */
export function hostCycle(input: {
  signedIn: boolean;
  /** The Host's last `PairStatus`; `null` while it is stopped. */
  status: HostPairStatus | null;
  /** The previous status shared to the partner. */
  wasSharing: boolean;
  /** Local ids of the workspaces open here. */
  open: string[];
  /** Ids of the workspaces the Host shares (local where known). */
  shared: string[];
}) {
  const { signedIn, status, wasSharing } = input;
  const sharing = signedIn && !!status?.pair?.outgoing;
  const stop =
    status !== null && !sharing && (!signedIn || (wasSharing && !status.code));
  const open = new Set(input.open);
  const shared = new Set(input.shared);
  return {
    sharing,
    stop,
    share: sharing ? input.open.filter((id) => !shared.has(id)) : [],
    unshare: sharing ? input.shared.filter((id) => !open.has(id)) : [],
  };
}

/**
 * Maps Host canonical workspace ids to the local ids open here. Bindings of workspaces that are
 * no longer open (a stale alias of a deleted workspace) are skipped: they must not shadow the live
 * alias of the same canonical id, or the Host project would look closed and be unshared.
 */
export function localByCanonicalId(
  bindings: Array<{
    state: string;
    workspaceId: string;
    canonicalWorkspaceId?: string;
  }>,
  open: string[],
) {
  const live = new Set(open);
  return new Map(
    bindings.flatMap((binding) =>
      binding.state === "active" &&
      binding.canonicalWorkspaceId &&
      live.has(binding.workspaceId)
        ? [[binding.canonicalWorkspaceId, binding.workspaceId] as const]
        : [],
    ),
  );
}

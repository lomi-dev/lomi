import { api, native } from "./api.ts";
import { t } from "./i18n.ts";

export type ReleaseClosePreparation = () => Promise<void>;

let pendingPreparation: string | undefined;
let preparing = false;
let agentControlPrepared = false;
const closeBlockers = new Set<() => boolean>();

/**
 * Lets a view outside the editor close guard keep unsaved work. A blocker
 * that returns true has shown its own prompt. Closing then stops before
 * any guard.
 */
export function blockApplicationClose(blocked: () => boolean) {
  closeBlockers.add(blocked);
  return () => void closeBlockers.delete(blocked);
}

async function releasePreparation() {
  if (pendingPreparation) {
    await api("android_exit", {
      action: { type: "resume", preparation: pendingPreparation },
    });
    pendingPreparation = undefined;
  }
  if (agentControlPrepared) {
    await api("agent_control_closing", { closing: false });
    agentControlPrepared = false;
  }
}

/** Shared by window closure, updater installation and plugin restart. */
export async function prepareApplicationClose(
  confirm: () => Promise<boolean>,
  saveCurrentSession: () => Promise<void>,
  protectWhileStopping?: () => {
    cancelled: () => boolean;
    release: () => void;
  },
): Promise<ReleaseClosePreparation | null> {
  if (preparing)
    throw new Error(t("Application shutdown is already in progress."));
  if ([...closeBlockers].some((blocked) => blocked())) return null;
  preparing = true;
  let protection:
    ReturnType<NonNullable<typeof protectWhileStopping>> | undefined;
  try {
    if (native) {
      // A failed release stays available for an explicit retry; it cannot silently
      // strand the native start/mutation gate while the application remains open.
      await releasePreparation();
      await api("agent_control_closing", { closing: true });
      agentControlPrepared = true;
      const token = await api<string>("android_exit", {
        action: { type: "begin" },
      });
      if (typeof token !== "string" || !token) {
        throw new Error(
          t("Could not prepare Android shutdown. Retry closing."),
        );
      }
      pendingPreparation = token;
    }
    if (!(await confirm())) {
      await releasePreparation();
      preparing = false;
      return null;
    }
    protection = protectWhileStopping?.();
    // Read the current session after asynchronous guards; never restore an old
    // session snapshot when a device stop fails or the user cancels closing.
    await saveCurrentSession();
    if (native && !protection?.cancelled()) {
      await api("android_exit", {
        action: {
          type: "finish",
          preparation: pendingPreparation,
          force: false,
        },
      });
    }
    if (protection?.cancelled()) {
      await releasePreparation();
      protection.release();
      preparing = false;
      return null;
    }
    const token = pendingPreparation;
    return async () => {
      if (pendingPreparation !== token) return;
      try {
        await releasePreparation();
      } finally {
        preparing = false;
        protection?.release();
      }
    };
  } catch (error) {
    preparing = false;
    protection?.release();
    try {
      await releasePreparation();
    } catch (releaseError) {
      throw new AggregateError(
        [error, releaseError],
        t("{error}; closing could not be cancelled: {releaseError}", {
          error: String(error),
          releaseError: String(releaseError),
        }),
      );
    }
    throw error;
  }
}

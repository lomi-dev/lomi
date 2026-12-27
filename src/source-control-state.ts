import { t } from "./i18n";
interface RepositoryState {
  message: string;
  /** The next commit replaces the last one. */
  amend: boolean;
  busy: boolean;
  remoteStatus: string;
  error: string;
  historyRevision: number;
  changesCollapsed: boolean;
}
const empty: RepositoryState = {
  message: "",
  amend: false,
  busy: false,
  remoteStatus: "",
  error: "",
  historyRevision: 0,
  changesCollapsed: false,
};

// Owned by the workbench so panel and project switches preserve pending work.
export class SourceControlState {
  private repositories = new Map<string, RepositoryState>();
  private selected = new Map<string, string | null>();
  private listeners = new Set<() => void>();
  private revision = 0;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.revision;
  private emit() {
    this.revision++;
    for (const listener of this.listeners) listener();
  }
  repository(root: string) {
    return this.repositories.get(root) ?? empty;
  }
  selection(project: string) {
    return this.selected.get(project) ?? null;
  }
  select(project: string, root: string | null) {
    this.selected.set(project, root);
    this.emit();
  }
  update(root: string, patch: Partial<RepositoryState>) {
    this.repositories.set(root, { ...this.repository(root), ...patch });
    this.emit();
  }
  /** `progress` shows while the action runs, `done` for a few seconds after it. */
  async run(
    root: string,
    action: () => Promise<unknown>,
    progress = "",
    done = "",
  ) {
    if (this.repository(root).busy)
      throw new Error(t("Wait for the current Git operation to finish."));
    this.update(root, { busy: true, remoteStatus: progress, error: "" });
    try {
      await action();
      this.update(root, { remoteStatus: done });
      if (done)
        setTimeout(() => {
          if (this.repository(root).remoteStatus === done)
            this.update(root, { remoteStatus: "" });
        }, 6000);
    } catch (error) {
      this.update(root, { remoteStatus: "" });
      throw error;
    } finally {
      this.update(root, {
        busy: false,
        historyRevision: this.repository(root).historyRevision + 1,
      });
    }
  }
  clearSubmittedMessage(root: string, submitted: string) {
    if (this.repository(root).message === submitted)
      this.update(root, { message: "" });
  }
}

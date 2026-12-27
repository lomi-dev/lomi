import { Channel, invoke } from "@tauri-apps/api/core";
import { showEditorFile } from "./editor-service";
import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import {
  LSPClient,
  LSPPlugin,
  Workspace,
  languageServerExtensions,
  type Transport,
  type WorkspaceFile,
} from "@codemirror/lsp-client";

type LspEvent =
  | { kind: "message"; message: string }
  | { kind: "exit"; code: number | null; stderr: string };

/** File extension → [native server id, LSP language id]. */
const servers: Record<string, [string, string]> = {
  ts: ["typescript", "typescript"],
  mts: ["typescript", "typescript"],
  cts: ["typescript", "typescript"],
  tsx: ["typescript", "typescriptreact"],
  js: ["typescript", "javascript"],
  mjs: ["typescript", "javascript"],
  cjs: ["typescript", "javascript"],
  jsx: ["typescript", "javascriptreact"],
  rs: ["rust", "rust"],
  py: ["python", "python"],
  pyi: ["python", "python"],
  go: ["go", "go"],
  c: ["clangd", "c"],
  h: ["clangd", "c"],
  cc: ["clangd", "cpp"],
  cpp: ["clangd", "cpp"],
  cxx: ["clangd", "cpp"],
  hpp: ["clangd", "cpp"],
  hh: ["clangd", "cpp"],
  css: ["css", "css"],
  scss: ["css", "scss"],
  less: ["css", "less"],
  html: ["html", "html"],
  htm: ["html", "html"],
  json: ["json", "json"],
  jsonc: ["json", "jsonc"],
  yaml: ["yaml", "yaml"],
  yml: ["yaml", "yaml"],
};

export function languageServerOf(relative: string) {
  const extension = relative.split(".").pop()?.toLowerCase() ?? "";
  return servers[extension];
}

export function pathToUri(path: string) {
  const slashed = path.replace(/\\/g, "/");
  const encoded = slashed
    .split("/")
    .map((part, index) =>
      index === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part),
    )
    .join("/");
  return `file://${encoded.startsWith("/") ? "" : "/"}${encoded}`;
}

export function uriToPath(uri: string) {
  if (!uri.startsWith("file://")) return null;
  const path = decodeURIComponent(uri.slice("file://".length));
  // file:///C:/x → C:/x on Windows.
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
}

interface Running {
  client: LSPClient;
  id: number;
  /** Rejects when the process ends, so callers never wait on a dead server. */
  exited: Promise<never>;
}
const clients = new Map<string, Promise<Running>>();
const missing = new Map<string, string>();

function start(server: string, root: string): Promise<Running> {
  const key = `${server}\0${root}`;
  const existing = clients.get(key);
  if (existing) return existing;
  const handlers = new Set<(message: string) => void>();
  const events = new Channel<LspEvent>();
  let id = -1;
  let initialized = false;
  let exit = (_reason: Error) => {};
  const exited = new Promise<never>((_, reject) => (exit = reject));
  exited.catch(() => {});
  const client = new LSPClient({
    rootUri: pathToUri(root),
    extensions: languageServerExtensions(),
    workspace: (client) => new LomiWorkspace(client, root),
  });
  const transport: Transport = {
    send: (message) => void invoke("lsp_send", { id, message }).catch(() => {}),
    subscribe: (handler) => void handlers.add(handler),
    unsubscribe: (handler) => void handlers.delete(handler),
  };
  events.onmessage = (event) => {
    if (event.kind === "message")
      for (const handler of handlers) handler(event.message);
    else {
      exit(new Error(event.stderr || `exit ${event.code}`));
      // A server that dies before initializing is broken (e.g. a rustup proxy
      // without the component): do not retry it this session.
      if (!initialized) missing.set(server, "");
      client.disconnect();
      // A stopped server's exit must not drop a newer one with the same key.
      if (clients.get(key) !== running) return;
      clients.delete(key);
      notifyStatus(key);
    }
  };
  const running = invoke<number>("lsp_start", { root, server, events })
    .then((value) => {
      id = value;
      client.connect(transport);
      void client.initializing.then(() => (initialized = true));
      return { client, id, exited };
    })
    .catch((error: unknown) => {
      if (clients.get(key) === running) clients.delete(key);
      const message = String(error);
      if (message.startsWith("NOT_INSTALLED:"))
        missing.set(server, message.slice("NOT_INSTALLED:".length));
      throw error;
    });
  clients.set(key, running);
  return running;
}

/**
 * The language-server extension for a file, or a reason why there is none.
 * Missing servers are remembered for the session so nothing is retried.
 */
export async function languageServerFor(
  root: string,
  path: string,
  relative: string,
): Promise<
  { extension: Extension; server: string; key: string } | { missing: string }
> {
  const match = languageServerOf(relative);
  if (!match) return { missing: "" };
  const [server, languageId] = match;
  const absent = missing.get(server);
  if (absent !== undefined) return { missing: absent };
  try {
    const { client, exited } = await start(server, root);
    await Promise.race([client.initializing, exited]);
    return {
      extension: client.plugin(pathToUri(path), languageId),
      server,
      key: `${server}\0${root}`,
    };
  } catch {
    return { missing: missing.get(server) ?? "" };
  }
}

export function stopLanguageServers() {
  for (const running of clients.values())
    void running
      .then(({ client, id }) => {
        client.disconnect();
        return invoke("lsp_stop", { id });
      })
      .catch(() => {});
  clients.clear();
  missing.clear();
}

const statusListeners = new Set<(key: string) => void>();
function notifyStatus(key: string) {
  for (const listener of statusListeners) listener(key);
}
/** Called with the server key when a language server exits. */
export function subscribeLanguageServers(listener: (key: string) => void) {
  statusListeners.add(listener);
  return () => void statusListeners.delete(listener);
}

interface OpenFile extends WorkspaceFile {
  view: EditorView;
}

/** Tracks one editor view per file (Lomi attaches a buffer to one view). */
class LomiWorkspace extends Workspace {
  files: OpenFile[] = [];
  private versions = new Map<string, number>();
  private root: string;
  constructor(client: LSPClient, root: string) {
    super(client);
    this.root = root;
  }
  private nextVersion(uri: string) {
    const version = (this.versions.get(uri) ?? -1) + 1;
    this.versions.set(uri, version);
    return version;
  }
  syncFiles() {
    const result: Array<ReturnType<Workspace["syncFiles"]>[number]> = [];
    for (const file of this.files) {
      const plugin = LSPPlugin.get(file.view);
      if (!plugin || plugin.unsyncedChanges.empty) continue;
      result.push({ changes: plugin.unsyncedChanges, file, prevDoc: file.doc });
      file.doc = file.view.state.doc;
      file.version = this.nextVersion(file.uri);
      plugin.clear();
    }
    return result;
  }
  openFile(uri: string, languageId: string, view: EditorView) {
    const previous = this.getFile(uri) as OpenFile | null;
    if (previous) {
      // A buffer moved to a new view: keep the server's copy open.
      previous.view = view;
      return;
    }
    const file: OpenFile = {
      uri,
      languageId,
      version: this.nextVersion(uri),
      doc: view.state.doc,
      view,
      getView: () => file.view,
    };
    this.files.push(file);
    this.client.didOpen(file);
  }
  closeFile(uri: string, view: EditorView) {
    const file = this.getFile(uri) as OpenFile | null;
    if (!file || file.view !== view) return;
    this.files = this.files.filter((candidate) => candidate !== file);
    this.client.didClose(uri);
  }
  override async displayFile(uri: string) {
    const path = uriToPath(uri);
    return path ? showEditorFile(this.root, path) : null;
  }
}

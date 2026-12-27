import ResourceIcon from "./ResourceIcon";
import {
  Fragment,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Redo2, RotateCcw, Save, Search, Undo2, X } from "./icons";
import {
  SPLIT_DIVIDER_SIZE,
  type EditorPosition,
  type FileTab,
  type FilePreviewView,
} from "./model";
import { errorMessage } from "./api";
import { loadedEditor, openEditorDocument } from "./editor-service";
import type { EditorDocument } from "./editor-runtime";
import { useKeybindings } from "./KeybindingsProvider";
import { useEditorPreferences } from "./EditorPreferencesProvider";
import { shortcutTitle } from "./keybindings";
import { IconButton, Modal } from "./ui";
import { Notice } from "./Notice";
import { isMarkdownFile } from "./markdown";
import FilePreviewToggle from "./FilePreviewToggle";
import ImagePreview from "./ImagePreview";
import { imagePreviewType, isSvgFile } from "./image-preview";
import SvgPreview from "./SvgPreview";
import { useAgentPreview } from "./agent-preview";
import { useT } from "./i18n";
import { displayPath } from "./file-path";
import {
  editorViewSettings,
  subscribeEditorViewSettings,
} from "./editor-view-settings";

const MarkdownPreview = lazy(() => import("./MarkdownPreview"));

interface Props {
  tab: FileTab;
  active?: boolean;
  onClose?: () => void;
  onPosition: (position: EditorPosition) => void;
  onPreviewView: (view: FilePreviewView) => void;
  onPreviewResize: (ratio: number) => void;
  onOpenFile: (root: string, relative: string) => void;
}

export default function FileEditor(props: Props) {
  if (
    !props.tab.untitled &&
    imagePreviewType(props.tab.relative) &&
    !isSvgFile(props.tab.relative) &&
    !loadedEditor(props.tab)
  )
    return (
      <ImagePreview
        key={`${props.tab.root}/${props.tab.relative}`}
        {...props}
      />
    );
  return <TextFileEditor {...props} />;
}

function TextFileEditor(props: Props) {
  const { t } = useT();
  const { ready } = useEditorPreferences();
  const [document, setDocument] = useState(() => loadedEditor(props.tab));
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!ready) return;
    let current = true;
    setError("");
    void openEditorDocument(props.tab)
      .then((document) => {
        if (current) setDocument(document);
      })
      .catch((error) => {
        if (current) setError(errorMessage(error));
      });
    return () => {
      current = false;
    };
  }, [props.tab.id, props.tab.root, props.tab.relative, attempt, ready]);
  if (!document)
    return (
      <div className="empty-message editor-loading" role="status">
        <ResourceIcon
          path={`${props.tab.root}/${props.tab.relative}`}
          size={25}
        />
        <strong>{props.tab.title}</strong>
        <p>{error || t("Opening file…")}</p>
        {error && (
          <button
            className="button"
            onClick={() => setAttempt((value) => value + 1)}
          >
            {t("Try again")}
          </button>
        )}
      </div>
    );
  return <DocumentEditor {...props} document={document} />;
}

function DocumentEditor({
  tab,
  active = true,
  onClose,
  document,
  onPosition,
  onPreviewView,
  onPreviewResize,
  onOpenFile,
}: Props & { document: EditorDocument }) {
  const { t } = useT();
  const agentPreview = useAgentPreview(tab.id);
  const status = useSyncExternalStore(document.subscribe, document.getSnapshot);
  const { breadcrumbs } = useSyncExternalStore(
    subscribeEditorViewSettings,
    editorViewSettings,
  );
  const symbols = status.symbols ? status.symbols.split("\n") : [];
  const { bindings } = useKeybindings();
  const host = useRef<HTMLDivElement>(null);
  const positionCallback = useRef(onPosition);
  positionCallback.current = onPosition;
  const [confirmation, setConfirmation] = useState<
    "reload" | "overwrite" | null
  >(null);
  const [busy, setBusy] = useState(false);
  const markdown = isMarkdownFile(tab.relative);
  const svg = isSvgFile(tab.relative);
  const view = markdown || svg ? (tab.previewView ?? "editor") : "editor";
  const previewRatio =
    typeof tab.previewRatio === "number" && Number.isFinite(tab.previewRatio)
      ? Math.max(0.1, Math.min(0.9, tab.previewRatio))
      : 0.5;
  const sourceVisible = view !== "preview";
  const wasSourceVisible = useRef(sourceVisible);
  useLayoutEffect(() => {
    if (!sourceVisible) return;
    document.attach(host.current!, tab);
    return () => {
      const position = document.position();
      document.detach();
      positionCallback.current(position);
    };
  }, [document, tab.id, sourceVisible]);
  useEffect(() => {
    const restoringSource = sourceVisible && !wasSourceVisible.current;
    wasSourceVisible.current = sourceVisible;
    if (
      active &&
      sourceVisible &&
      (restoringSource ||
        !host.current
          ?.closest(".file-editor")
          ?.contains(window.document.activeElement))
    )
      document.focus();
  }, [active, document, sourceVisible, view]);
  const save = () =>
    void document
      .save()
      .catch((error) => document.reportError(errorMessage(error)));
  const confirm = async () => {
    setBusy(true);
    try {
      if (confirmation === "reload") await document.reload();
      else await document.save(true);
      setConfirmation(null);
    } catch (error) {
      document.reportError(errorMessage(error));
      setConfirmation(null);
    } finally {
      setBusy(false);
    }
  };
  const previewToggle = (markdown || svg) && (
    <FilePreviewToggle
      kind={svg ? "SVG" : "Markdown"}
      view={view}
      onChange={onPreviewView}
    />
  );
  const resizePreview = (ratio: number) =>
    onPreviewResize(Math.max(0.1, Math.min(0.9, ratio)));
  return (
    <section
      className="file-editor"
      aria-label={t("Editor for {name}", { name: tab.title })}
    >
      <header className="editor-heading" data-pane-drag-handle>
        <ResourceIcon path={document.path} size={15} />
        <span className="editor-path" title={displayPath(document.path)}>
          {tab.untitled
            ? tab.title
            : breadcrumbs
              ? [...tab.relative.split(/[\\/]/), ...symbols].map(
                  (part, index, parts) => (
                    <Fragment key={index}>
                      {index > 0 && (
                        <span
                          className="editor-crumb-separator"
                          aria-hidden="true"
                        >
                          ›
                        </span>
                      )}
                      <span
                        className={
                          index >= parts.length - symbols.length
                            ? "editor-crumb-symbol"
                            : undefined
                        }
                      >
                        {part}
                      </span>
                    </Fragment>
                  ),
                )
              : tab.relative}
          {status.dirty ? " •" : ""}
        </span>
        <div className="editor-actions">
          <IconButton
            title={t("Undo")}
            disabled={status.readOnly || !sourceVisible}
            onClick={() => document.command("undo")}
          >
            <Undo2 size={15} />
          </IconButton>
          <IconButton
            title={t("Redo")}
            disabled={status.readOnly || !sourceVisible}
            onClick={() => document.command("redo")}
          >
            <Redo2 size={15} />
          </IconButton>
          <IconButton
            title={shortcutTitle(t("Find in file"), bindings.findFile)}
            disabled={!sourceVisible}
            onClick={() => document.command("findFile")}
          >
            <Search size={15} />
          </IconButton>
          <IconButton
            title={t("Reload from disk")}
            disabled={status.saving || !!tab.untitled}
            onClick={() => setConfirmation("reload")}
          >
            <RotateCcw size={15} />
          </IconButton>
          <button
            className="button editor-save"
            title={shortcutTitle(t("Save file"), bindings.saveFile)}
            disabled={
              status.readOnly ||
              status.saving ||
              (!status.dirty && !tab.untitled) ||
              status.conflict
            }
            onClick={save}
          >
            <Save size={14} />
            {status.saving ? t("Saving…") : t("Save")}
          </button>
          {onClose && (
            <IconButton
              title={t("Close {name} panel", { name: tab.title })}
              onClick={onClose}
            >
              <X size={15} />
            </IconButton>
          )}
        </div>
      </header>
      {status.conflict && (
        <Notice
          className="editor-notice"
          tone="warning"
          role="alert"
          action={
            <>
              <button
                className="text-button"
                onClick={() => setConfirmation("reload")}
              >
                {t("Reload from disk…")}
              </button>
              <button
                className="text-button"
                disabled={status.saving || status.readOnly}
                onClick={() => setConfirmation("overwrite")}
              >
                {t("Overwrite disk version…")}
              </button>
            </>
          }
        >
          {t("This file changed on disk. Your edits are preserved.")}
        </Notice>
      )}
      {status.error && (
        <Notice className="editor-notice" tone="error">
          {status.error}
        </Notice>
      )}
      <div
        className={`editor-content${view === "split" ? " is-split" : ""}${markdown || svg ? " has-preview" : ""}`}
        style={
          view === "split"
            ? {
                gridTemplateColumns: `minmax(0, ${previewRatio}fr) ${SPLIT_DIVIDER_SIZE}px minmax(0, ${1 - previewRatio}fr)`,
              }
            : undefined
        }
      >
        {sourceVisible && <div className="editor-host" ref={host} />}
        {view === "split" && (
          <div
            className="split-divider file-preview-divider"
            role="separator"
            aria-label={t("Resize preview")}
            aria-orientation="vertical"
            aria-valuemin={10}
            aria-valuemax={90}
            aria-valuenow={Math.round(previewRatio * 100)}
            tabIndex={0}
            onDoubleClick={() => resizePreview(0.5)}
            onKeyDown={(event) => {
              if (event.key === "Home" || event.key === "End") {
                event.preventDefault();
                resizePreview(event.key === "Home" ? 0.1 : 0.9);
              } else if (
                ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(
                  event.key,
                )
              ) {
                event.preventDefault();
                resizePreview(
                  previewRatio +
                    (["ArrowLeft", "ArrowUp"].includes(event.key)
                      ? -0.05
                      : 0.05),
                );
              }
            }}
            onPointerDown={(event) => {
              if (!event.isPrimary || event.button !== 0) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (!event.currentTarget.hasPointerCapture(event.pointerId))
                return;
              const bounds =
                event.currentTarget.parentElement?.getBoundingClientRect();
              if (!bounds) return;
              const availableWidth = bounds.width - SPLIT_DIVIDER_SIZE;
              if (availableWidth <= 0) return;
              resizePreview(
                (event.clientX - bounds.left - SPLIT_DIVIDER_SIZE / 2) /
                  availableWidth,
              );
            }}
            onPointerUp={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId))
                event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onPointerCancel={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId))
                event.currentTarget.releasePointerCapture(event.pointerId);
            }}
          />
        )}
        {view !== "editor" && svg && (
          <SvgPreview
            tab={tab}
            document={document}
            active={active && !sourceVisible}
          >
            {previewToggle}
          </SvgPreview>
        )}
        {view !== "editor" && markdown && (
          <Suspense
            fallback={
              <div
                className="empty-message markdown-preview-loading"
                role="status"
              >
                {t("Loading preview…")}
              </div>
            }
          >
            <MarkdownPreview
              document={document}
              onOpenFile={onOpenFile}
              assetPermit={
                tab.agentPreview
                  ? (agentPreview?.assetPermit ?? null)
                  : undefined
              }
            />
          </Suspense>
        )}
        {(!svg || view === "editor") && previewToggle}
      </div>
      {confirmation && (
        <Modal
          protectTheme
          tone="warning"
          title={
            confirmation === "reload"
              ? t("Reload file from disk?")
              : t("Overwrite disk version?")
          }
          closeDisabled={busy}
          onClose={() => {
            if (!busy) setConfirmation(null);
          }}
        >
          <div className="dialog-layout">
            <div className="dialog-content">
              <p>
                {confirmation === "reload"
                  ? t(
                      "Reloading replaces the editor contents with the version on disk. Unsaved edits can be brought back with Undo.",
                    )
                  : t(
                      "Saving replaces the version currently on disk with your editor contents. Changes made by another program will be replaced.",
                    )}
              </p>
              <p className="editor-confirm-path">{document.path}</p>
            </div>
            <div className="dialog-actions">
              <button
                className="button"
                autoFocus
                disabled={busy}
                onClick={() => setConfirmation(null)}
              >
                {t("Cancel")}
              </button>
              <button
                className="button button-primary button-danger"
                disabled={busy}
                onClick={() => void confirm()}
              >
                {busy
                  ? t("Working…")
                  : confirmation === "reload"
                    ? t("Reload file")
                    : t("Overwrite file")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}

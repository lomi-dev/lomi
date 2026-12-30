import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api } from "../api";
import ContextMenu, { type ContextAction } from "../ContextMenu";
import { useT } from "../i18n";
import { Copy, LoaderCircle, Mic, MicOff, Settings } from "../icons";
import { IconButton } from "../ui";
import { chooseModel, chosenModel } from "./stt-preferences";
import {
  copyTranscript,
  copyUnsent,
  recentTranscripts,
  dictationState,
  retryDictation,
  startDictation,
  stopDictation,
  subscribeDictation,
  type DictationTarget,
} from "./stt-runtime";

function elapsed(since: number) {
  const seconds = Math.max(0, Math.floor((Date.now() - since) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

type Model = { id: string; name: string; state: string; languages: string[] };
type Menu = { anchor: DOMRect; models: Model[] };

export default function MicStatusButton({
  target,
  side,
}: {
  /** Resolved when recording starts, so the text lands where speaking began. */
  target: () => DictationTarget | null;
  /** Status-bar side; the button leads Source Control's group. */
  side: "left" | "right";
}) {
  const { t, tp } = useT();
  const state = useSyncExternalStore(subscribeDictation, dictationState);
  const [hint, setHint] = useState<string>();
  const [, tick] = useState(0);
  const [available, setAvailable] = useState(false);
  const [menu, setMenu] = useState<Menu>();
  const trigger = useRef<HTMLButtonElement>(null);
  // Another panel's session owns the microphone.
  // Builds without the `stt` feature have no such command: the button stays hidden.
  useEffect(() => {
    api<{ available: boolean; modelReady: boolean }>("stt_status").then(
      (status) => {
        setAvailable(status.available);
        // Warm the engine so the first dictation does not wait for GPU setup.
        if (status.available && status.modelReady)
          void api("stt_prepare").catch(() => {});
      },
      () => setAvailable(false),
    );
  }, []);
  const recording = state.phase === "recording";
  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => tick((n) => n + 1), 500);
    return () => window.clearInterval(timer);
  }, [recording]);
  if (!available) return null;

  const busy = state.phase === "starting" || state.phase === "transcribing";
  const title =
    hint ??
    (state.phase === "error"
      ? (state.message ?? t("Speech recognition failed"))
      : recording
        ? t("Stop dictation (Esc cancels)")
        : state.phase === "transcribing"
          ? t("Recognizing speech…")
          : state.phase === "starting"
            ? t("Starting the microphone…")
            : t("Dictate"));

  function click() {
    setMenu(undefined);
    if (menu && !recording) return;
    // A starting microphone can take ~1.5 s to deliver sound; allow stopping.
    if (recording || state.phase === "starting") return stopDictation();
    if (state.unsent) return void copyUnsent().catch(() => {});
    if (state.retryTarget) return retryDictation();
    if (busy) return;
    const next = target();
    if (!next) {
      setHint(t("Click into an AI chat or a terminal to dictate"));
      return;
    }
    setHint(undefined);
    // Asked on every click: a model may have been downloaded or deleted meanwhile.
    void api<{ modelReady: boolean }>("stt_status").then(
      ({ modelReady }) =>
        modelReady
          ? startDictation(next)
          : api("open_settings", { page: "speech" }),
      () => {},
    );
  }

  async function openMenu(button: HTMLButtonElement) {
    trigger.current = button;
    const models = await api<Model[]>("stt_list_models").catch(() => []);
    setMenu({
      anchor: button.getBoundingClientRect(),
      models: models.filter((model) => model.state === "ready"),
    });
  }

  const actions = (open: Menu): (ContextAction | string | null)[] => {
    const chosen =
      open.models.find((model) => model.id === chosenModel()) ?? open.models[0];
    // Items are keyed by label, so a repeated transcript is listed once.
    const recent = [...new Set(recentTranscripts())];
    return [
      ...(open.models.length
        ? [
            t("Speech model"),
            ...open.models.map(({ id, name, languages }) => ({
              label: name,
              badge:
                languages.length === 1 && languages[0] === "en"
                  ? t("English")
                  : tp(
                      languages.length,
                      "{count} language",
                      "{count} languages",
                    ),
              checked: id === chosen?.id,
              run: () => chooseModel(id),
            })),
            null,
          ]
        : []),
      ...(recent.length
        ? [
            t("Recent transcriptions"),
            ...recent.map((text) => ({
              label: text,
              description: t("Copy"),
              badge: <Copy size={14} />,
              run: () => void copyTranscript(text).catch(() => {}),
            })),
            null,
          ]
        : []),
      {
        label: t("Speech settings"),
        icon: <Settings size={14} />,
        run: () => void api("open_settings", { page: "speech" }),
      },
    ];
  };

  const button = (
    <IconButton
      title={title}
      className="icon-button stt-mic"
      data-phase={state.phase}
      aria-pressed={recording}
      aria-busy={busy || undefined}
      aria-haspopup="menu"
      aria-expanded={!!menu}
      onClick={click}
      onBlur={() => setHint(undefined)}
      onContextMenu={(event) => {
        event.preventDefault();
        void openMenu(event.currentTarget);
      }}
      onKeyDown={(event) => {
        if (
          event.key === "ContextMenu" ||
          (event.shiftKey && event.key === "F10")
        ) {
          event.preventDefault();
          void openMenu(event.currentTarget);
        }
      }}
    >
      {state.phase === "transcribing" ? (
        <LoaderCircle size={14} className="stt-spin" />
      ) : state.phase === "error" ? (
        <MicOff size={14} />
      ) : (
        <Mic size={14} />
      )}
      {recording && (
        <>
          <span
            className="stt-level"
            style={{ transform: `scaleY(${0.15 + state.level * 0.85})` }}
          />
          <span className="stt-time">{elapsed(state.startedAt)}</span>
        </>
      )}
    </IconButton>
  );
  // The live preview; what is inserted is the final recognition.
  const live = state.preview;
  const showPreview =
    (recording || state.phase === "transcribing") &&
    !!live &&
    !!(live.text || live.tentative);
  const extras = (
    <>
      {showPreview && (
        <span className="stt-preview" data-side={side} aria-hidden="true">
          <PreviewText text={live.text} tentative={live.tentative} />
        </span>
      )}
      <span className="stt-live" aria-live="polite">
        {recording
          ? t("Dictation started")
          : state.phase === "transcribing"
            ? t("Recognizing speech…")
            : ""}
      </span>
      {menu && (
        <ContextMenu
          x={side === "right" ? menu.anchor.right : menu.anchor.left}
          y={menu.anchor.bottom + 6}
          above={menu.anchor.top - 6}
          align={side === "right" ? "end" : "start"}
          trigger={trigger}
          className="stt-menu"
          label={t("Dictation")}
          actions={actions(menu)}
          onClose={() => setMenu(undefined)}
        />
      )}
    </>
  );
  return (
    <div className="status-panel-control" data-side={side}>
      {button}
      {extras}
    </div>
  );
}

/** Keeps the newest words when the preview outgrows the bubble. */
const PREVIEW_CHARS = 280;

function PreviewText({ text, tentative }: { text: string; tentative: string }) {
  const joined = text && tentative ? `${text} ${tentative}` : text || tentative;
  const cut = Math.max(0, joined.length - PREVIEW_CHARS);
  const stable = joined.slice(
    cut,
    Math.max(cut, joined.length - tentative.length),
  );
  return (
    <>
      {cut > 0 && "…"}
      {stable}
      <span className="stt-preview-tentative">
        {joined.slice(Math.max(cut, joined.length - tentative.length))}
      </span>
    </>
  );
}

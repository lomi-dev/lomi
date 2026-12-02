import "../settings-sections.css";
import "../settings-speech.css";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Channel } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, errorMessage, native } from "../api";
import { formatBytes } from "../android/settings-model";
import { Download, ExternalLink, Trash2, X } from "../icons";
import { useT } from "../i18n";
import {
  SettingRow,
  SettingsNotice,
  SettingsPage,
  SettingsSection,
} from "../settings-ui";
import Select from "../Select";
import { IconButton, Modal } from "../ui";
import MicrophoneList from "./MicrophoneList";
import VocabularyList from "./VocabularyList";
import {
  chooseModel,
  chosenModel,
  livePreview,
  setLivePreview,
  pauseMedia,
  setPauseMedia,
  setVoiceBarEnabled,
  setVoiceBarPosition,
  subscribeChosenModel,
  vocabulary,
  voiceBarEnabled,
  voiceBarPosition,
  type VoiceBarPosition,
} from "./stt-preferences";

interface ModelView {
  id: string;
  name: string;
  size: number;
  languages: string[];
  license: string;
  repository: string;
  errorPl: number | null;
  errorEn: number | null;
  cpuSecondsPer30s: number | null;
  gpuSecondsPer30s: number | null;
  state: "ready" | "partial" | "missing" | "downloading";
  downloadedBytes: number;
}

interface Progress {
  phase: "downloading" | "verifying";
  bytes: number;
  total: number;
  bytesPerSec: number;
}

// Five-step scales over the catalog's measured CPU time per 30 s of speech
// and word error rate; exact values stay in each rating's tooltip. An
// unmeasured value has no score, so it is not shown as the worst rating.
const speedScore = (seconds: number | null) =>
  seconds === null
    ? null
    : 5 - [2.5, 4, 8, 22].filter((limit) => seconds > limit).length;
const accuracyScore = (error: number | null) =>
  error === null
    ? null
    : 5 - [5, 7, 10, 15].filter((limit) => error > limit).length;

function Rating({
  label,
  score,
  detail,
}: {
  label: string;
  score: number | null;
  detail: string;
}) {
  const { t } = useT();
  if (score === null)
    return (
      <span className="speech-rating" aria-label={label}>
        –
      </span>
    );
  const text = t("{label}: {score} of 5", { label, score });
  return (
    <span
      className="speech-rating"
      role="img"
      aria-label={detail ? `${text}. ${detail}` : text}
      title={detail || undefined}
    >
      {[1, 2, 3, 4, 5].map((step) => (
        <span key={step} data-lit={step <= score || undefined} />
      ))}
    </span>
  );
}

export default function SpeechSettingsPage() {
  const { t, tp, locale } = useT();
  const chosen = useSyncExternalStore(subscribeChosenModel, chosenModel);
  const vocabularyText = useSyncExternalStore(subscribeChosenModel, vocabulary);
  const preview = useSyncExternalStore(subscribeChosenModel, livePreview);
  const pausing = useSyncExternalStore(subscribeChosenModel, pauseMedia);
  const voiceBar = useSyncExternalStore(subscribeChosenModel, voiceBarEnabled);
  const voiceBarPos = useSyncExternalStore(
    subscribeChosenModel,
    voiceBarPosition,
  );
  const updateVoiceBar = (enabled: boolean, position: VoiceBarPosition) => {
    setVoiceBarEnabled(enabled);
    setVoiceBarPosition(position);
    void api("stt_configure_voicebar", { enabled, position }).catch(() => {});
  };
  const vocabularyCount = vocabularyText
    .split("\n")
    .filter((line) => line.trim()).length;
  const [available, setAvailable] = useState(false);
  const [permission, setPermission] = useState<string>();
  const [models, setModels] = useState<ModelView[]>([]);
  const [progress, setProgress] = useState<{ id: string } & Progress>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [deleting, setDeleting] = useState<ModelView>();

  const refresh = useCallback(
    () =>
      api<ModelView[]>("stt_list_models")
        .then(setModels)
        .catch(() => {}),
    [],
  );
  useEffect(() => {
    api<{ available: boolean; permission: string }>("stt_status")
      .then((status) => {
        setAvailable(status.available);
        setPermission(status.permission);
        if (status.available) void refresh();
      })
      .catch(() => {});
  }, [refresh]);

  const fail = (id: string, reason: unknown) => {
    const message = errorMessage(reason);
    const code = /^([a-z-]+): /.exec(message)?.[1];
    if (code === "cancelled") return;
    setErrors((all) => ({
      ...all,
      [id]:
        code === "network"
          ? t("Download interrupted. Resume to continue.")
          : code === "integrity"
            ? t(
                "The file was damaged in transit and was removed. Download it again.",
              )
            : code === "disk-full"
              ? t("Not enough disk space.")
              : code === "busy"
                ? t("This model is in use. Try again when dictation ends.")
                : message,
    }));
  };
  const clear = (id: string) =>
    setErrors(({ [id]: _removed, ...rest }) => rest);

  const download = async (id: string) => {
    clear(id);
    const channel = new Channel<Progress>();
    channel.onmessage = (next) => setProgress({ id, ...next });
    setProgress({
      id,
      phase: "downloading",
      bytes: 0,
      total: 0,
      bytesPerSec: 0,
    });
    // The list marks this model as downloading from the first poll on.
    void refresh();
    try {
      await api("stt_download_model", { id, progress: channel });
    } catch (reason) {
      fail(id, reason);
    }
    setProgress(undefined);
    void refresh();
  };
  const cancel = (id: string) =>
    api("stt_cancel_download", { id }).catch((reason) => fail(id, reason));
  const remove = async (model: ModelView) => {
    setDeleting(undefined);
    clear(model.id);
    try {
      await api("stt_delete_model", { id: model.id });
      if (chosenModel() === model.id) chooseModel(null);
    } catch (reason) {
      fail(model.id, reason);
    }
    void refresh();
  };

  if (!available) return null;

  const effective =
    models.find((m) => m.id === chosen && m.state === "ready") ??
    models.find((m) => m.state === "ready");
  const recommended =
    locale === "en" ? "parakeet-unified-en-0.6b" : "parakeet-ultra";
  const languages = (list: string[]) =>
    list.length === 1 && list[0] === "en"
      ? t("English")
      : list.includes("pl")
        ? tp(
            list.length - 1,
            "Polish and {count} more language",
            "Polish and {count} more languages",
          )
        : tp(list.length, "{count} language", "{count} languages");
  const openSource = (model: ModelView) => {
    const url = `https://huggingface.co/${model.repository}`;
    if (native) {
      void openUrl(url).catch((reason) => fail(model.id, reason));
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <SettingsPage title={t("Speech")} className="speech-settings-page">
      {permission === "denied" && (
        <SettingsNotice
          tone="warning"
          action={
            <button
              type="button"
              className="button"
              onClick={() =>
                void api("stt_open_privacy_settings").catch(() => {})
              }
            >
              {t("Open system settings")}
            </button>
          }
        >
          {t(
            "Lomi has no access to the microphone. Allow it in system settings, then restart Lomi. Programs started in Lomi terminals use the same permission.",
          )}
        </SettingsNotice>
      )}
      <SettingsSection title={t("Input")}>
        <MicrophoneList />
      </SettingsSection>

      <SettingsSection title={t("Speech model")}>
        <div className="speech-model speech-model-head" aria-hidden="true">
          <span />
          <span>{t("Model")}</span>
          <span>{t("Speed")}</span>
          <span>{t("Accuracy")}</span>
          <span />
        </div>
        <ul className="speech-model-list">
          {models.map((model) => {
            const live = progress?.id === model.id ? progress : undefined;
            const busy = model.state === "downloading" || live !== undefined;
            const total = live?.total || model.size;
            const bytes = live ? live.bytes : model.downloadedBytes;
            const percent = Math.min(100, Math.floor((bytes / total) * 100));
            const errorRates = [
              model.errorPl !== null &&
                t("Polish {error}% errors", { error: model.errorPl }),
              model.errorEn !== null &&
                t("English {error}% errors", { error: model.errorEn }),
            ]
              .filter(Boolean)
              .join(", ");
            const timing =
              model.cpuSecondsPer30s !== null && model.gpuSecondsPer30s !== null
                ? t("~{cpu} s CPU / ~{gpu} s GPU per 30 s of speech", {
                    cpu: model.cpuSecondsPer30s,
                    gpu: model.gpuSecondsPer30s,
                  })
                : "";
            return (
              <li key={model.id} className="speech-model">
                {model.state === "ready" && !busy ? (
                  <input
                    type="radio"
                    name="speech-model"
                    aria-label={t("Use {name}", { name: model.name })}
                    checked={effective?.id === model.id}
                    onChange={() => chooseModel(model.id)}
                  />
                ) : (
                  <span />
                )}
                <div className="speech-model-name">
                  <span className="speech-model-title">
                    {model.name}
                    {model.id === recommended && (
                      <span className="speech-badge">{t("Recommended")}</span>
                    )}
                  </span>
                  <span className="speech-meta speech-model-meta">
                    <span>{languages(model.languages)}</span>
                    <span>{model.license}</span>
                    <button
                      type="button"
                      className="speech-link"
                      onClick={() => openSource(model)}
                    >
                      {t("Source")}
                      <ExternalLink size={12} aria-hidden="true" />
                    </button>
                  </span>
                </div>
                <Rating
                  label={t("Speed")}
                  score={speedScore(model.cpuSecondsPer30s)}
                  detail={timing}
                />
                <Rating
                  label={t("Accuracy")}
                  score={accuracyScore(
                    (locale === "pl" ? model.errorPl : null) ?? model.errorEn,
                  )}
                  detail={errorRates}
                />
                <div className="speech-model-action">
                  {busy ? (
                    <>
                      <span className="speech-meta">
                        {live?.phase === "verifying"
                          ? t("Verifying…")
                          : `${percent}%`}
                      </span>
                      <IconButton
                        title={t("Cancel download")}
                        onClick={() => void cancel(model.id)}
                      >
                        <X size={16} />
                      </IconButton>
                    </>
                  ) : model.state === "ready" ? (
                    <>
                      <span className="speech-meta">
                        {formatBytes(model.size)}
                      </span>
                      <IconButton
                        title={t("Delete {name}", { name: model.name })}
                        onClick={() => setDeleting(model)}
                      >
                        <Trash2 size={16} />
                      </IconButton>
                    </>
                  ) : (
                    <>
                      <span className="speech-meta">
                        {formatBytes(model.size)}
                      </span>
                      <IconButton
                        title={
                          model.state === "partial"
                            ? t("Resume download of {name}", {
                                name: model.name,
                              })
                            : t("Download {name}", { name: model.name })
                        }
                        disabled={progress !== undefined}
                        onClick={() => void download(model.id)}
                      >
                        <Download size={16} />
                      </IconButton>
                    </>
                  )}
                </div>
                {busy && (
                  <div className="speech-model-detail">
                    <progress
                      aria-label={t("Download progress for {title}", {
                        title: model.name,
                      })}
                      max={live ? total || undefined : undefined}
                      value={live && total ? bytes : undefined}
                    />
                    {live && live.phase !== "verifying" && (
                      <span className="speech-meta">
                        {t("{done} of {total}, {speed}/s", {
                          done: formatBytes(bytes),
                          total: formatBytes(total),
                          speed: formatBytes(live.bytesPerSec),
                        })}
                      </span>
                    )}
                  </div>
                )}
                {errors[model.id] && (
                  <p className="speech-model-detail speech-error" role="alert">
                    {errors[model.id]}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </SettingsSection>

      <SettingsSection
        title={t("Vocabulary")}
        count={vocabularyCount || undefined}
      >
        <VocabularyList />
      </SettingsSection>

      <SettingsSection title={t("Dictation")}>
        <SettingRow
          label={t("Show text while speaking")}
          htmlFor="speech-preview"
          description={t(
            "Recognizes speech as you talk and shows it above the microphone. The final text is recognized again when you stop.",
          )}
        >
          <input
            id="speech-preview"
            type="checkbox"
            role="switch"
            className="settings-switch"
            checked={preview}
            onChange={(event) => setLivePreview(event.target.checked)}
          />
        </SettingRow>
        <SettingRow
          label={t("Pause media while dictating")}
          htmlFor="speech-pause-media"
          description={t(
            "Pauses music and videos playing in other apps while recording and resumes them when it ends.",
          )}
        >
          <input
            id="speech-pause-media"
            type="checkbox"
            role="switch"
            className="settings-switch"
            checked={pausing}
            onChange={(event) => setPauseMedia(event.target.checked)}
          />
        </SettingRow>
        <SettingRow
          label={t("Floating voice bar")}
          htmlFor="speech-voicebar"
          description={t(
            "Shows a compact recording and transcription indicator on screen while Lomi is in the background.",
          )}
        >
          <input
            id="speech-voicebar"
            type="checkbox"
            role="switch"
            className="settings-switch"
            checked={voiceBar}
            onChange={(event) =>
              updateVoiceBar(event.target.checked, voiceBarPos)
            }
          />
        </SettingRow>
        <SettingRow
          label={t("Voice bar position")}
          htmlFor="speech-voicebar-position"
          description={t("Where the floating voice bar appears on screen.")}
        >
          <Select
            id="speech-voicebar-position"
            aria-label={t("Voice bar position")}
            disabled={!voiceBar}
            value={voiceBarPos}
            onChange={(value) =>
              updateVoiceBar(voiceBar, value as VoiceBarPosition)
            }
            options={[
              { value: "top", label: t("Top center") },
              { value: "bottom", label: t("Bottom center") },
              { value: "left", label: t("Left center") },
              { value: "right", label: t("Right center") },
            ]}
          />
        </SettingRow>
      </SettingsSection>

      {deleting && (
        <Modal
          role="alertdialog"
          tone="danger"
          title={t("Delete {name}?", { name: deleting.name })}
          descriptionId="speech-delete-description"
          onClose={() => setDeleting(undefined)}
        >
          <div className="dialog-form dialog-layout">
            <div className="dialog-content">
              <p id="speech-delete-description">
                {t("You can download it again later.")}
              </p>
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="button"
                onClick={() => setDeleting(undefined)}
              >
                {t("Cancel")}
              </button>
              <button
                type="button"
                className="button button-primary button-danger"
                onClick={() => void remove(deleting)}
              >
                {t("Delete")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </SettingsPage>
  );
}

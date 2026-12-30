import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { localChat, useChatBackend, type ChatBackend } from "./chat-backend";
import { useT } from "../i18n";
import type { CliAgent } from "../cli-agents";
import { Check, ChevronDown } from "../icons";
import { ProviderIcon } from "../ProviderIcon";
import { Menu, placePopup } from "../ui";
import { applyModelPrefs, pickableModels, shortModelName } from "./providers";
import type { CliModel, ProviderEntry } from "./types";

export interface Choice {
  instanceId: string;
  model: string;
}

/** Stands for the CLI's own model while its list is unknown; older chats still use it. */
const CLI_DEFAULT = "default";
// Keyed by backend and CLI: a Host reports its own CLIs' models.
const cliModels = new Map<string, Promise<CliModel[]>>();
// Settled lists, read synchronously on mount to avoid an empty first render.
const loadedCliModels = new Map<string, CliModel[]>();
const modelsKey = (cli: CliAgent, backend: ChatBackend) =>
  `${backend.key}\0${cli}`;
export const cachedCliModels = (cli: CliAgent, backend = localChat) =>
  loadedCliModels.get(modelsKey(cli, backend));
export function loadCliModels(
  cli: CliAgent,
  refresh = false,
  backend = localChat,
) {
  const key = modelsKey(cli, backend);
  if (refresh) cliModels.delete(key);
  let models = cliModels.get(key);
  if (!models) {
    models = backend.invoke<CliModel[]>("ai_cli_models", { cli, refresh }).then(
      (list) => {
        // A list without real models is usually transient (a CLI rewriting its model
        // cache, not signed in yet), so it is not kept: the next load asks the CLI again.
        if (list.some((model) => model.id !== CLI_DEFAULT))
          loadedCliModels.set(key, list);
        else cliModels.delete(key);
        return list;
      },
      () => {
        cliModels.delete(key);
        return [];
      },
    );
    cliModels.set(key, models);
  }
  return models;
}

/** Model ids offered for an entry; CLI lists come from the installed CLI. */
export function useEntryModels(entry: ProviderEntry | undefined) {
  const cli = entry?.cli ?? null;
  const backend = useChatBackend();
  const [fetched, setFetched] = useState<CliModel[]>(
    () => (cli && cachedCliModels(cli, backend)) || [],
  );
  useEffect(() => {
    let live = true;
    setFetched((cli && cachedCliModels(cli, backend)) || []);
    if (cli)
      void loadCliModels(cli, false, backend).then(
        (next) => live && setFetched(next),
      );
    return () => {
      live = false;
    };
  }, [cli, backend]);
  return cli
    ? pickableModels(
        applyModelPrefs(
          fetched.map((model) => model.id),
          entry?.modelPrefs ?? [],
        ),
      )
    : (entry?.models ?? []);
}

interface ModelOption {
  id: string;
  label: string;
}

/** Pickable models (with display names) for every entry, keyed by instance id. */
function useModelGroups(entries: readonly ProviderEntry[], open: boolean) {
  const backend = useChatBackend();
  const clis = [
    ...new Set(entries.flatMap((entry) => (entry.cli ? [entry.cli] : []))),
  ];
  const [cli, setCli] = useState<Partial<Record<CliAgent, CliModel[]>>>(() =>
    Object.fromEntries(
      clis.flatMap((id) => {
        const list = cachedCliModels(id, backend);
        return list ? [[id, list]] : [];
      }),
    ),
  );
  const key = clis.join(",");
  useEffect(() => {
    let live = true;
    for (const id of key ? (key.split(",") as CliAgent[]) : [])
      void loadCliModels(id, false, backend).then(
        (list) => live && setCli((current) => ({ ...current, [id]: list })),
      );
    return () => {
      live = false;
    };
    // Reopening the picker retries CLIs whose list was empty.
  }, [key, open, backend]);
  const groups = new Map<string, ModelOption[]>();
  for (const entry of entries) {
    if (!entry.cli) {
      groups.set(
        entry.instanceId,
        entry.models.map((id) => ({
          id,
          label: shortModelName(id, entry.label),
        })),
      );
      continue;
    }
    const reported = cli[entry.cli] ?? [];
    const labels = new Map(reported.map((model) => [model.id, model.label]));
    groups.set(
      entry.instanceId,
      pickableModels(
        applyModelPrefs(
          reported.map((model) => model.id),
          entry.modelPrefs,
        ),
      ).map((id) => ({
        id,
        label: shortModelName(labels.get(id) ?? id, entry.label),
      })),
    );
  }
  return groups;
}

/** Providers on the left, the models of the chosen one on the right. */
export default function ProviderModelPicker({
  entries,
  value,
  onChange,
  disabled,
}: {
  entries: readonly ProviderEntry[];
  value: Choice;
  onChange: (choice: Choice) => void;
  disabled: boolean;
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const groups = useModelGroups(entries, open);
  const entry = entries.find((item) => item.instanceId === value.instanceId);
  const own = groups.get(value.instanceId) ?? [];
  const first = own[0]?.id;
  useEffect(() => {
    if (!value.model && first && entry)
      onChange({ instanceId: entry.instanceId, model: first });
  }, [value.model, first, entry, onChange]);
  const current = own.find((model) => model.id === value.model);
  const visible = entries
    .filter((item) => item.available)
    .map((item) => ({ item, models: groups.get(item.instanceId) ?? [] }))
    .filter((group) => group.models.length > 0);
  // Provider whose models fill the right column; follows the selection when opened.
  const [browse, setBrowse] = useState(value.instanceId);
  const shown =
    visible.find((group) => group.item.instanceId === browse) ?? visible[0];
  const close = () => setOpen(false);
  // Sized for the longest list so switching providers never resizes (and moves) the menu.
  const rows = Math.max(
    visible.length > 1 ? visible.length : 0,
    ...visible.map((group) => group.models.length),
  );
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const button = root.current!.querySelector("button")!;
    const popup = root.current!.querySelector<HTMLElement>(".menu")!;
    // In the top layer the chat pane cannot clip it.
    popup.popover = "manual";
    if (!popup.matches(":popover-open")) popup.showPopover();
    const place = (event?: Event) => {
      if (event && popup.contains(event.target as Node)) return;
      placePopup(button, popup, "end");
    };
    place();
    popup.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
    const resize = () => place();
    document.addEventListener("scroll", place, true);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", resize);
    };
  }, [open, rows]);
  const pick = (instanceId: string, model: string) => {
    onChange({ instanceId, model });
    close();
  };
  return (
    <div ref={root} className="thread-picker">
      <button
        type="button"
        className="thread-picker-trigger"
        data-menu-trigger
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={entry ? `${entry.label} · ${value.model}` : undefined}
        onClick={() => {
          if (open) return close();
          setBrowse(value.instanceId);
          setOpen(true);
        }}
      >
        {entry && <ProviderIcon kind={entry.kind} cli={entry.cli} />}
        <span className="thread-picker-label">
          {current?.label ||
            (value.model === CLI_DEFAULT ? t("CLI default") : value.model) ||
            t("Choose a model")}
        </span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && (
        <Menu
          className={`thread-picker-menu${visible.length > 1 ? " has-providers" : ""}`}
          onClose={close}
        >
          {!shown ? (
            <p className="thread-picker-empty">{t("No models available.")}</p>
          ) : (
            <div
              className="thread-picker-body"
              style={{ "--picker-rows": rows } as CSSProperties}
            >
              {visible.length > 1 && (
                <ul
                  className="thread-picker-providers"
                  aria-label={t("Providers")}
                >
                  {visible.map(({ item }) => (
                    <li key={item.instanceId}>
                      <button
                        type="button"
                        aria-pressed={item.instanceId === shown.item.instanceId}
                        onClick={() => setBrowse(item.instanceId)}
                      >
                        <ProviderIcon kind={item.kind} cli={item.cli} />
                        <span className="thread-picker-name">{item.label}</span>
                        {item.instanceId === value.instanceId &&
                          item.instanceId !== shown.item.instanceId && (
                            <span
                              className="thread-picker-dot"
                              aria-hidden="true"
                            />
                          )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <ul
                key={shown.item.instanceId}
                className="thread-picker-models"
                aria-label={shown.item.label}
              >
                {shown.models.map((model) => {
                  const active =
                    shown.item.instanceId === value.instanceId &&
                    model.id === value.model;
                  // Only the id tells two models with the same name apart.
                  const twin = shown.models.some(
                    (other) => other !== model && other.label === model.label,
                  );
                  return (
                    <li key={model.id}>
                      <button
                        type="button"
                        aria-current={active || undefined}
                        title={model.id}
                        onClick={() => pick(shown.item.instanceId, model.id)}
                      >
                        <span className="thread-picker-name">
                          {model.label}
                        </span>
                        {twin && <code>{model.id}</code>}
                        {active && <Check size={14} aria-hidden="true" />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </Menu>
      )}
    </div>
  );
}

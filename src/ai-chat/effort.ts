import type { ChatDefaults, CliModel } from "./types";

/** Effort prefilled for a new chat: the default model's, else the fallback's, else none. */
export function initialEffort(
  defaults: ChatDefaults | undefined,
  choice: { instanceId: string; model: string },
): string | null {
  const same = (item?: { instanceId: string | null; model: string | null }) =>
    item?.instanceId === choice.instanceId && item?.model === choice.model;
  if (same(defaults)) return defaults?.effort ?? null;
  if (same(defaults?.fallback ?? undefined))
    return defaults?.fallback?.effort ?? null;
  return null;
}

/** The model's efforts from a CLI model list; null while the list is not loaded, failed or lacks the model. */
export const modelEfforts = (
  models: readonly CliModel[] | undefined,
  model: string,
) => models?.find((item) => item.id === model)?.efforts ?? null;

/** The effort when the model accepts it; otherwise null (Default). Unknown efforts (null) keep it. */
export const effortFor = (
  effort: string | null | undefined,
  efforts: readonly string[] | null,
) =>
  efforts === null
    ? (effort ?? null)
    : effort && efforts.includes(effort)
      ? effort
      : null;

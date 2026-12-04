import { msg } from "../i18n.ts";
import type { PluginEntry } from "./host.ts";
export const categories = [
  { value: "views", label: msg("Views") },
  { value: "commands", label: msg("Commands") },
  { value: "fills", label: msg("Interface") },
] as const;
export const installedPlugins = (entries: PluginEntry[]) =>
  entries.filter((entry) => !entry.manifest || !!entry.manifest.entry);
/** Installed packages that match the search text and both filters, by name. */
export const visiblePlugins = (
  entries: PluginEntry[],
  search: string,
  filter: string,
  category: string,
) => {
  const query = search.trim().toLowerCase();
  return installedPlugins(entries)
    .filter((entry) => {
      const matchesState =
        filter === "all" ||
        (filter === "enabled" && entry.enabled) ||
        (filter === "disabled" && !!entry.manifest?.entry && !entry.enabled) ||
        (filter === "attention" &&
          (entry.error || entry.status?.error || entry.restartRequired));
      return (
        matchesState &&
        (category === "all" ||
          categories.some(
            ({ value }) =>
              value === category &&
              entry.manifest?.contributes?.[value]?.length,
          )) &&
        `${entry.manifest?.name ?? ""} ${entry.id} ${entry.manifest?.description ?? ""}`
          .toLowerCase()
          .includes(query)
      );
    })
    .sort((a, b) =>
      (a.manifest?.name ?? a.id).localeCompare(b.manifest?.name ?? b.id),
    );
};

import ResourceIcon from "./ResourceIcon";
import { useEffect, useId, useRef } from "react";
import { Check, ChevronDown, Globe, Menu as MenuIcon } from "./icons";
import type { RemoteRow } from "./remote-workspace-rows";
import {
  githubHint,
  SOURCES,
  useGithubStatus,
  type SourceKind,
} from "./project-sources";
import { basename } from "./model";
import type { Project } from "./model";
import { Menu } from "./ui";
import { useT } from "./i18n";
import { displayPath } from "./file-path";

export default function ProjectSwitcher({
  projects,
  activeProjectId,
  expanded,
  onToggle,
  onClose,
  onSelect,
  onSource,
  remoteRows = [],
  selectedRemote,
  onSelectRemote,
}: {
  projects: Project[];
  /** Workspaces shared on the signed-in account; listed after the local projects. */
  remoteRows?: RemoteRow[];
  selectedRemote?: RemoteRow;
  onSelectRemote?: (row: RemoteRow) => void;
  activeProjectId: string | null;
  expanded: boolean;
  onToggle: () => void;
  onClose: () => void;
  onSelect: (path: string) => void;
  onSource: (kind: SourceKind) => void;
}) {
  const { t } = useT();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const focusLast = useRef(false);
  const menuId = useId();
  const project = selectedRemote
    ? undefined
    : projects.find((project) => project.id === activeProjectId);

  useEffect(() => {
    if (!expanded) return;
    const items = menu.current?.querySelectorAll<HTMLButtonElement>("button");
    items?.[focusLast.current ? items.length - 1 : 0]?.focus();
  }, [expanded]);

  return (
    <div className="titlebar-project">
      <button
        ref={trigger}
        type="button"
        className={`project-switcher${project || selectedRemote ? "" : " project-switcher-empty"}`}
        data-menu-trigger
        aria-haspopup="menu"
        aria-expanded={expanded}
        aria-controls={expanded ? menuId : undefined}
        title={
          selectedRemote
            ? t("Remote workspace on {host}", { host: selectedRemote.hostName })
            : project
              ? displayPath(project.path)
              : t("Open recent project")
        }
        onClick={() => {
          focusLast.current = false;
          onToggle();
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          focusLast.current = event.key === "ArrowUp";
          if (!expanded) onToggle();
        }}
      >
        {selectedRemote ? (
          <Globe size={14} aria-hidden="true" />
        ) : project ? (
          <ResourceIcon path={project.path} folder root size={14} />
        ) : (
          <MenuIcon size={13} aria-hidden="true" />
        )}
        <span>
          {selectedRemote
            ? selectedRemote.name
            : project
              ? basename(project.path)
              : t("Open recent project")}
        </span>
        <ChevronDown
          className="switcher-chevron"
          size={11}
          aria-hidden="true"
        />
      </button>
      {expanded && (
        <Menu className="project-menu" onClose={onClose}>
          <div
            ref={menu}
            id={menuId}
            role="menu"
            aria-label={t("Projects")}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onClose();
                trigger.current?.focus();
                return;
              }
              if (event.key === "Tab") {
                onClose();
                return;
              }
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
                return;
              event.preventDefault();
              const items = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  "button",
                ),
              );
              const current = items.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              const next =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? items.length - 1
                    : (current +
                        (event.key === "ArrowDown" ? 1 : -1) +
                        items.length) %
                      items.length;
              items[next]?.focus();
            }}
          >
            {projects.length > 0 && (
              <>
                <div className="menu-label">{t("Recent projects")}</div>
                <div
                  className="recent-projects"
                  role="group"
                  aria-label={t("Recent projects")}
                >
                  {projects.map((candidate) => (
                    <button
                      type="button"
                      role="menuitem"
                      tabIndex={-1}
                      className="menu-item"
                      key={candidate.id}
                      title={displayPath(candidate.path)}
                      aria-current={
                        candidate.id === project?.id ? "true" : undefined
                      }
                      onClick={() => {
                        trigger.current?.focus();
                        onSelect(candidate.path);
                      }}
                    >
                      <ResourceIcon
                        path={candidate.path}
                        folder
                        root
                        size={14}
                      />
                      <span>{basename(candidate.path)}</span>
                      {candidate.id === project?.id && (
                        <Check size={13} aria-hidden="true" />
                      )}
                    </button>
                  ))}
                </div>
                <div className="menu-divider" role="separator" />
              </>
            )}
            {remoteRows.length > 0 && (
              <>
                <div className="menu-label">{t("Remote workspaces")}</div>
                <div
                  className="recent-projects"
                  role="group"
                  aria-label={t("Remote workspaces")}
                >
                  {remoteRows.map((row) => {
                    const active =
                      selectedRemote?.hostId === row.hostId &&
                      selectedRemote.workspaceId === row.workspaceId;
                    return (
                      <button
                        type="button"
                        role="menuitem"
                        tabIndex={-1}
                        className="menu-item"
                        key={`${row.hostId}:${row.workspaceId}`}
                        title={t("Remote workspace on {host}", {
                          host: row.hostName,
                        })}
                        aria-current={active ? "true" : undefined}
                        aria-disabled={!row.online || undefined}
                        onClick={() => {
                          if (!row.online) return;
                          trigger.current?.focus();
                          onSelectRemote?.(row);
                        }}
                      >
                        <Globe size={14} aria-hidden="true" />
                        <span>{row.name}</span>
                        {active && <Check size={13} aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
                <div className="menu-divider" role="separator" />
              </>
            )}
            <div className="menu-label">{t("Open project")}</div>
            <SourceItems
              onSource={(kind) => {
                trigger.current?.focus();
                onSource(kind);
              }}
            />
          </div>
        </Menu>
      )}
    </div>
  );
}

// Mounted only while the menu is open, so GitHub is checked on demand.
function SourceItems({ onSource }: { onSource: (kind: SourceKind) => void }) {
  const { t } = useT();
  const github = useGithubStatus();
  return SOURCES.map(({ kind, label, Icon }) => {
    const unavailable = kind === "github" && !github?.available;
    return (
      <button
        key={kind}
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="menu-item"
        aria-disabled={unavailable || undefined}
        title={unavailable ? githubHint(github) : undefined}
        onClick={() => {
          if (!unavailable) onSource(kind);
        }}
      >
        <Icon size={14} />
        <span>{t(label)}…</span>
      </button>
    );
  });
}

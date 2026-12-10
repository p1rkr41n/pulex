import * as React from "react";
import { Sidebar } from "./Sidebar";
import { StateRef, mutableGet, awaitableUpdate_ } from "oneref";
import { getHostBridge } from "host-bridge";
import * as Immutable from "immutable";
import { AppState } from "../AppState";
import { AppStateWithTabs, TabEntry } from "../tabManager";
import * as reltab from "reltab";
import * as log from "loglevel";
import _, { throttle } from "lodash";

import {
  Button,
  Classes,
  Icon,
  InputGroup,
  Intent,
  Spinner,
} from "@blueprintjs/core";
import { useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import {
  DataSourceNode,
  DataSourcePath,
} from "reltab";
import { actions } from "../toadviewer";
import {
  MultipleLoadingManager,
  getCanonicalPathFromDSPath,
} from "../MultipleLoadingManager";
import {
  ProjectWorkspaceFile,
  ProjectWorkspaceManager,
  ProjectWorkspaceProject,
} from "../ProjectWorkspaceManager";
import {
  ProjectFilesTable,
  getRelativeParentDir,
  formatFileBytes,
  getFileFormatIcon,
} from "./ProjectFilesTable";
import { registerZoneActions } from "../keyboardNav";
import { KeyBadge } from "./KeyBadge";
import {
  TuiModalShell,
} from "./TuiModalShell";
import {
  TuiContextMenuShell,
  TuiContextMenuItem,
} from "./TuiContextMenuShell";

export { getRelativeParentDir, formatFileBytes, getFileFormatIcon };

interface SidebarTabActionsApi {
  openTabForDataSource?: (
    dsPath: DataSourcePath,
    stateRef: StateRef<AppState>,
    options?: { forceDuplicate?: boolean; forceReopen?: boolean }
  ) => Promise<string>;
  closeTabsForCanonicalPaths?: (
    canonicalPaths: string[],
    stateRef: StateRef<AppState>
  ) => Promise<void>;
}

const tabActions = actions as unknown as SidebarTabActionsApi;

function readTabs(st: AppState): Immutable.List<TabEntry> {
  const typed = st as unknown as AppStateWithTabs;
  if (Immutable.List.isList(typed.tabs)) {
    return typed.tabs as Immutable.List<TabEntry>;
  }
  const raw = (st as unknown as { get?: (k: string) => unknown }).get?.("tabs");
  return Immutable.List.isList(raw)
    ? (raw as Immutable.List<TabEntry>)
    : Immutable.List<TabEntry>();
}

function readActiveTabId(st: AppState): string | null {
  const typed = st as unknown as AppStateWithTabs;
  if (typed.activeTabId !== undefined) {
    return typed.activeTabId;
  }
  const raw = (st as unknown as { get?: (k: string) => unknown }).get?.(
    "activeTabId"
  );
  return typeof raw === "string" ? raw : null;
}

export interface DataSourceSidebarProps {
  expanded: boolean;
  stateRef: StateRef<AppState>;
}

export const formatRowCountCompact = (count: number): string => {
  if (count == null || isNaN(count)) return "";
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`;
  return `${count}`;
};

export const FileTreeItemLabel: React.FC<{
  dsNode: DataSourceNode;
  dsPath: DataSourcePath;
  stateRef: StateRef<AppState>;
}> = ({ dsNode, dsPath, stateRef }) => {
  const key = useMemo(() => JSON.stringify(dsPath), [dsPath]);
  const canonicalPath = useMemo(() => getCanonicalPathFromDSPath(dsPath), [dsPath]);
  const manager = MultipleLoadingManager.getInstance();
  const [, forceUpdate] = useReducer((x) => x + 1, 0);

  useEffect(() => {
    const unsub = manager.subscribe(() => {
      forceUpdate();
    });
    return unsub;
  }, [manager]);

  const item = manager.getItem(key) || manager.getItemByCanonical(canonicalPath);

  const appState = mutableGet(stateRef);
  const tabs = readTabs(appState);
  const isCurrentActiveView = useMemo(() => {
    if (!appState.viewState?.dsPath) return false;
    const activeKey = JSON.stringify(appState.viewState.dsPath);
    if (activeKey === key) return true;
    const activeCanonical = getCanonicalPathFromDSPath(appState.viewState.dsPath);
    return activeCanonical === canonicalPath;
  }, [appState.viewState?.dsPath, key, canonicalPath]);

  const hasReadyTab = useMemo(() => {
    const normTarget = canonicalPath.replace(/[\/\\]+/g, "\\").toLowerCase();
    return tabs.some((t) => {
      if (!t.canonicalPath || t.viewState?.dataView == null) return false;
      return (
        t.canonicalPath === canonicalPath ||
        t.canonicalPath.replace(/[\/\\]+/g, "\\").toLowerCase() === normTarget
      );
    });
  }, [tabs, canonicalPath]);

  const nodeStatus = (dsNode as any).initialStatus;
  const isProcessing =
    (item ? item.status === "processing" : false) ||
    nodeStatus === "PROCESSING" ||
    nodeStatus === "STARTED";
  const isError = !isProcessing && (item ? item.status === "error" : nodeStatus === "ERROR");
  const isModified =
    !isProcessing && !isError && (item ? item.status === "modified" : nodeStatus === "MODIFIED");
  const isReady =
    !isProcessing &&
    !isError &&
    !isModified &&
    (isCurrentActiveView ||
      hasReadyTab ||
      (item ? item.status === "ready" : nodeStatus === "READY"));
  const isPending =
    !isProcessing &&
    !isError &&
    !isModified &&
    !isReady &&
    (item ? item.status === "pending" : nodeStatus === "PENDING");
  const percent = item ? item.percent : 0;

  const rawRowCount = (dsNode as any).rawRowCount;
  const rowCountText =
    rawRowCount != null && rawRowCount !== "" && !isNaN(Number(rawRowCount))
      ? formatRowCountCompact(Number(rawRowCount))
      : undefined;
  const fileSizeBytes = dsNode.fileSizeBytes;

  const [hoverCardOpen, setHoverCardOpen] = useState(false);
  const [hoverCoords, setHoverCoords] = useState<{ left: number; top: number }>({
    left: 280,
    top: 120,
  });
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dismissedRef = useRef(false);

  const clearHoverTimers = () => {
    if (openTimerRef.current !== null) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const updateHoverCoords = () => {
    const rect = triggerRef.current?.getBoundingClientRect?.();
    if (!rect) return;
    const winW = typeof window !== "undefined" ? window.innerWidth || 1024 : 1024;
    const winH = typeof window !== "undefined" ? window.innerHeight || 768 : 768;
    setHoverCoords({
      left: Math.max(8, Math.min(rect.right + 8, winW - 350)),
      top: Math.max(8, Math.min(rect.top, winH - 180)),
    });
  };

  const scheduleHoverOpen = () => {
    if (dismissedRef.current) return;
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (hoverCardOpen || openTimerRef.current !== null) return;
    openTimerRef.current = setTimeout(() => {
      openTimerRef.current = null;
      updateHoverCoords();
      setHoverCardOpen(true);
    }, 350);
  };

  const scheduleHoverClose = () => {
    if (openTimerRef.current !== null) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setHoverCardOpen(false);
    }, 200);
  };

  useEffect(() => {
    return () => clearHoverTimers();
  }, []);

  useEffect(() => {
    if (!hoverCardOpen || typeof window === "undefined") return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Esc") {
        dismissedRef.current = true;
        clearHoverTimers();
        setHoverCardOpen(false);
      }
    };
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [hoverCardOpen]);

  const statusTitle = isProcessing
    ? `${dsNode.displayName} - Loading ${Math.round(percent)}%`
    : isModified
      ? "Source file modified. Click to reload"
      : isError
        ? `Error: ${item?.error || "Failed to load file"}`
        : isReady
          ? `${dsNode.displayName} (Ready, Parquet cache hit)`
          : isPending
            ? `${dsNode.displayName} - Waiting for background ingest`
            : `${dsNode.displayName} (Click to open)`;

  const hoverCard = (
    <div
      className="pulex-file-hover-card file-hover-card"
      role="tooltip"
      style={{
        position: "fixed",
        left: hoverCoords.left,
        top: hoverCoords.top,
        zIndex: 2800,
      }}
      onMouseEnter={() => {
        if (closeTimerRef.current !== null) {
          clearTimeout(closeTimerRef.current);
          closeTimerRef.current = null;
        }
      }}
      onMouseLeave={scheduleHoverClose}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="file-hover-name">{dsNode.displayName}</div>
      <div className="file-hover-row">
        <span className="file-hover-label">Full path:</span>
        <span className="file-hover-val" title={canonicalPath}>
          {canonicalPath}
        </span>
      </div>
      {fileSizeBytes != null && fileSizeBytes > 0 && (
        <div className="file-hover-row">
          <span className="file-hover-label">Original size:</span>
          <span className="file-hover-val">{formatFileBytes(fileSizeBytes)}</span>
        </div>
      )}
      {rawRowCount != null && rawRowCount !== "" && !isNaN(Number(rawRowCount)) && (
        <div className="file-hover-row">
          <span className="file-hover-label">Total rows:</span>
          <span className="file-hover-val">{Number(rawRowCount).toLocaleString()} rows</span>
        </div>
      )}
      <div className="file-hover-row">
        <span className="file-hover-label">Status:</span>
        <span
          className={`file-hover-val ${isReady
            ? "text-success"
            : isModified
              ? "text-danger"
              : isProcessing
                ? "text-primary"
                : ""
            }`}
        >
          {isProcessing
            ? `Processing (${Math.round(percent)}%)`
            : isReady
              ? "Ready (Parquet cache)"
              : isModified
                ? "Modified (source changed)"
                : isError
                  ? "Error"
                  : isPending
                    ? "Pending"
                    : "Idle"}
        </span>
      </div>
    </div>
  );

  return (
    <div
      ref={triggerRef}
      className="file-node-tooltip-wrapper"
      onMouseEnter={() => {
        dismissedRef.current = false;
        scheduleHoverOpen();
      }}
      onMouseLeave={scheduleHoverClose}
      onFocus={() => {
        dismissedRef.current = false;
        updateHoverCoords();
        if (closeTimerRef.current !== null) {
          clearTimeout(closeTimerRef.current);
          closeTimerRef.current = null;
        }
        setHoverCardOpen(true);
      }}
      onBlur={scheduleHoverClose}
    >
      <div className="file-node-row">
        <span
          className={`file-node-title ds-file-node-title ${isReady
            ? "status-ready ds-status-ready"
            : isModified
              ? "status-modified ds-status-modified"
              : isProcessing
                ? "status-processing ds-status-processing"
                : isError
                  ? "status-error ds-status-error"
                  : isPending
                    ? "status-pending ds-status-pending"
                    : "status-idle ds-status-idle"
            }`}
          title={statusTitle}
        >
          {dsNode.displayName}
        </span>

        <div className="file-node-meta">
          {isProcessing ? (
            <span className="file-node-rowcount file-node-percent">{Math.round(percent)}%</span>
          ) : rowCountText ? (
            <span className="file-node-rowcount">{rowCountText}</span>
          ) : null}

          {isReady && (
            <span className="status-dot status-dot-ready" title="Ready (cache hit)">
              ●
            </span>
          )}
          {isModified && (
            <span
              className="status-badge-modified ds-file-node-modified-badge"
              title="Source file modified. Click to reload"
            >
              MODIFIED
            </span>
          )}
          {isProcessing && (
            <span
              className="status-spinner-wrapper ds-file-node-percent"
              title={`Loading ${Math.round(percent)}%`}
            >
              <Spinner size={11} intent={Intent.PRIMARY} />
            </span>
          )}
          {isPending && (
            <span className="status-dot status-dot-pending" title="Waiting for background ingest">
              ◌
            </span>
          )}
          {isError && (
            <span
              className="status-dot status-dot-error ds-file-node-error-badge"
              title={item?.error || "Error loading file"}
              style={{ display: "inline-flex", alignItems: "center", justifyContent: "center" }}
            >
              <Icon icon="error" size={12} style={{ color: "var(--pulex-status-danger, #dc2626)" }} />
            </span>
          )}
        </div>
      </div>
      {hoverCardOpen && hoverCard}
    </div>
  );
};

export const ProjectNodeLabel: React.FC<{
  project: ProjectWorkspaceProject;
  isActive: boolean;
  isExpanded: boolean;
  headerButtonId: string;
  panelId: string;
  onToggle: () => void;
  onAddFile: (e: React.MouseEvent) => void;
  onMoreActions: (e: React.MouseEvent<HTMLElement>) => void;
  onMoveOrphan?: (e: React.MouseEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onRenameCommit?: (newName: string) => Promise<boolean | void> | void;
}> = ({
  project,
  isActive,
  isExpanded,
  headerButtonId,
  panelId,
  onToggle,
  onAddFile,
  onMoreActions,
  onMoveOrphan,
  onContextMenu,
  onRenameCommit,
}) => {
    const isOrphan = project.isOrphan === true;
    const [isEditingName, setIsEditingName] = useState(false);
    const [tempName, setTempName] = useState(project.projectName);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
      setTempName(project.projectName);
    }, [project.projectName]);

    useEffect(() => {
      if (isEditingName && inputRef.current) {
        inputRef.current.focus();
        inputRef.current.select();
      }
    }, [isEditingName]);

    const handleCommitRename = async () => {
      if (!isEditingName) return;
      setIsEditingName(false);
      const trimmed = tempName.trim();
      if (trimmed && trimmed !== project.projectName) {
        if (onRenameCommit) {
          await onRenameCommit(trimmed);
        } else {
          const pwManager = ProjectWorkspaceManager.getInstance();
          await pwManager.renameProject(project.projectId, trimmed);
        }
      } else {
        setTempName(project.projectName);
      }
    };

    const handleCancelRename = () => {
      setIsEditingName(false);
      setTempName(project.projectName);
    };

    const formattedSize = useMemo(() => {
      const b = Number(project.totalBytes) || 0;
      if (b >= 1024 * 1024 * 1024) return (b / (1024 * 1024 * 1024)).toFixed(1) + " GB";
      if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + " MB";
      if (b >= 1024) return (b / 1024).toFixed(0) + " KB";
      return b + " B";
    }, [project.totalBytes]);

    return (
      <div
        className={`project-node-row ${isActive ? "is-active" : ""} ${isOrphan ? "is-orphan" : ""}`}
        onContextMenu={onContextMenu}
      >
        {isEditingName ? (
          <div className="project-node-title-group">
            <input
              ref={inputRef}
              className="project-title-inline-input"
              aria-label={`Rename project ${project.projectName}`}
              value={tempName}
              autoFocus
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onChange={(e) => setTempName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.stopPropagation();
                  handleCommitRename();
                } else if (e.key === "Escape") {
                  e.stopPropagation();
                  handleCancelRename();
                }
              }}
              onBlur={handleCommitRename}
            />
          </div>
        ) : (
          <h3>
            <button
              type="button"
              id={headerButtonId}
              className="pulex-project-accordion-trigger"
              aria-expanded={isExpanded}
              aria-controls={panelId}
              onClick={(e) => {
                e.stopPropagation();
                onToggle();
              }}
              onDoubleClick={(e) => {
                if (!isOrphan) {
                  e.stopPropagation();
                  setIsEditingName(true);
                }
              }}
            >
              <span className="project-caret-wrapper" aria-hidden="true">
                <Icon
                  icon={isExpanded ? "chevron-down" : "chevron-right"}
                  size={14}
                  className="project-caret-icon"
                />
              </span>
              <Icon
                icon={project.isOrphan ? "archive" : "projects"}
                size={14}
                aria-hidden="true"
                className="project-kind-icon"
                style={{
                  color: project.isOrphan
                    ? "var(--pulex-group-transform-text, #78350f)"
                    : "var(--pulex-group-data-text, #075985)",
                  marginRight: 6,
                  flexShrink: 0,
                }}
              />
              <div className="project-node-title-group">
                <span
                  className="project-title-text"
                  title={isOrphan ? project.projectName : "Double-click to rename"}
                >
                  {project.projectName}
                </span>
                {isActive && !isOrphan && (
                  <span className="project-active-badge" title="Active project">
                    ACTIVE
                  </span>
                )}
                {isOrphan && (
                  <span className="orphan-badge" title="Legacy migrated files">
                    Legacy
                  </span>
                )}
              </div>
            </button>
          </h3>
        )}

        <div className="project-node-right" onClick={(e) => e.stopPropagation()}>
          {!isOrphan ? (
            <>
              <span className="project-meta-pill">
                {project.fileCount} {project.fileCount === 1 ? "file" : "files"}
                {project.totalBytes > 0 && ` • ${formattedSize}`}
              </span>

              <div className="project-hover-actions">
                <Button
                  className="project-hover-btn"
                  icon="plus"
                  minimal={true}
                  small={true}
                  aria-label={`Add files to ${project.projectName}`}
                  title={`Add files to ${project.projectName}`}
                  onClick={onAddFile}
                />
                <Button
                  className="project-hover-btn"
                  icon="more"
                  minimal={true}
                  small={true}
                  aria-label={`More actions for ${project.projectName}`}
                  aria-haspopup="menu"
                  title={`More actions for ${project.projectName}`}
                  onClick={onMoreActions}
                />
              </div>
            </>
          ) : (
            <div className="project-orphan-actions">
              <span className="project-meta-pill orphan-pill">
                {project.fileCount} {project.fileCount === 1 ? "file" : "files"}
                {project.totalBytes > 0 && ` • ${formattedSize}`}
              </span>
              <Button
                className="project-orphan-move-btn"
                icon="inheritance"
                intent={Intent.WARNING}
                minimal={true}
                small={true}
                text="Move all"
                aria-label={`Move all legacy files from ${project.projectName} to active project`}
                title="Move all legacy files to active project"
                onClick={onMoveOrphan}
              />
            </div>
          )}
        </div>
      </div>
    );
  };

export const DataSourceSidebar: React.FC<DataSourceSidebarProps> = ({
  expanded,
  stateRef,
}) => {
  const pwManager = ProjectWorkspaceManager.getInstance();
  const [projects, setProjects] = useState<ProjectWorkspaceProject[]>([]);
  const [projectFilesMap, setProjectFilesMap] = useState<Map<string, ProjectWorkspaceFile[]>>(new Map());
  const [activeProjectId, setActiveProjectId] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState("");
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [renameTarget, setRenameTarget] = useState<{
    projectId: string;
    currentName: string;
  } | null>(null);
  const [renameNewName, setRenameNewName] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<{
    projectId: string;
    projectName: string;
    fileCount: number;
    formattedSize: string;
    affectedTabCount: number;
  } | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<{
    projectId: string;
    projectName: string;
    fileCount: number;
    formattedSize: string;
    affectedTabCount: number;
  } | null>(null);
  const [purgeAllOpen, setPurgeAllOpen] = useState(false);
  const [deleteAllOpen, setDeleteAllOpen] = useState(false);
  const [deleteAllConfirmText, setDeleteAllConfirmText] = useState("");
  const [allCacheFormattedSize, setAllCacheFormattedSize] = useState("0 MB");
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [, setTreeState] = useState<any[]>([]);

  const [projectContextMenu, setProjectContextMenu] = useState<{
    x: number;
    y: number;
    project: ProjectWorkspaceProject;
  } | null>(null);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [workspaceMenuPos, setWorkspaceMenuPos] = useState<{ x: number; y: number }>({
    x: 180,
    y: 44,
  });

  const idPrefix = useId();
  const isMountedRef = useRef(true);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const workspaceMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const refreshWorkspaceRef = useRef<() => Promise<void>>(async () => {});
  const [, forceUpdate] = useReducer((x) => x + 1, 0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const appState = mutableGet(stateRef);
  const tabs = readTabs(appState);
  const activeTabId = readActiveTabId(appState);
  const activeTab = activeTabId
    ? tabs.find((t) => t.tabId === activeTabId)
    : undefined;
  const activeFilePath = useMemo(() => {
    if (activeTab?.canonicalPath) return activeTab.canonicalPath;
    if (activeTab?.dsPath) return getCanonicalPathFromDSPath(activeTab.dsPath);
    if (!appState.viewState?.dsPath) return undefined;
    return getCanonicalPathFromDSPath(appState.viewState.dsPath);
  }, [activeTab?.canonicalPath, activeTab?.dsPath, appState.viewState?.dsPath]);

  const normPath = (p: string) => {
    return (p || "").replace(/\\/g, "/").toLowerCase();
  };

  const refreshWorkspaceData = async () => {
    try {
      if (isMountedRef.current) {
        setWorkspaceError(null);
      }
      const ws = await pwManager.getWorkspace();
      if (!isMountedRef.current) return;
      setActiveProjectId(ws.activeProjectId || ws.projects[0]?.projectId || "");
      const newFilesMap = new Map<string, ProjectWorkspaceFile[]>();
      const fileItemsForMLM: any[] = [];
      const curAppState = mutableGet(stateRef);
      const rtc = curAppState.rtc;

      for (const proj of ws.projects) {
        const files = await pwManager.getProjectFiles(proj.projectId);
        newFilesMap.set(proj.projectId, files);

        for (const f of files) {
          let fileDsc: any = null;
          if (rtc) {
            try {
              fileDsc = await rtc.connect({ providerName: "localfs", resourceId: f.filePath });
            } catch { }
          }
          if (!fileDsc) {
            fileDsc = {
              getChildren: async () => [],
              getTableName: async (dsPath: DataSourcePath) => getCanonicalPathFromDSPath(dsPath),
              isCacheReady: () => f.status === "READY",
              getCacheStatus: () =>
                f.status === "READY"
                  ? "VALID"
                  : f.status === "MODIFIED"
                    ? "MODIFIED"
                    : "UNPROCESSED",
            };
          }

          const dsPath: DataSourcePath = {
            sourceId: { providerName: "localfs", resourceId: f.filePath },
            path: ["."],
          };

          fileItemsForMLM.push({
            dsPath,
            dsc: fileDsc,
            fileName: f.fileName,
            fileSizeBytes: f.fileSizeBytes,
          });
        }
      }

      if (fileItemsForMLM.length > 0) {
        MultipleLoadingManager.getInstance().registerFiles(fileItemsForMLM, stateRef);
      }

      if (!isMountedRef.current) return;
      setProjects(ws.projects);
      setProjectFilesMap(newFilesMap);

      // Eliminate legacy root redundancy: all files belong to projects
      const projectTreeNodes: any[] = ws.projects;
      setTreeState(projectTreeNodes);
    } catch (err: any) {
      console.error("error loading workspace data: ", err);
      if (isMountedRef.current) {
        setWorkspaceError(err?.message || "Failed to load workspace projects.");
      }
    }
  };
  refreshWorkspaceRef.current = refreshWorkspaceData;

  const throttledRefresh = useRef(
    throttle(async function refreshDataSources(): Promise<void> {
      await refreshWorkspaceData();
    }, 150)
  );

  useEffect(() => {
    refreshWorkspaceData();
    const unsubPW = pwManager.subscribe(() => {
      throttledRefresh.current();
    });
    const unsubMLM = MultipleLoadingManager.getInstance().subscribe(() => {
      forceUpdate();
    });
    return () => {
      throttledRefresh.current.cancel?.();
      unsubPW();
      unsubMLM();
    };
  }, []);

  useEffect(() => {
    if (!expanded) return;
    const focusSearchInput = () => {
      const el = searchInputRef.current;
      if (el) {
        el.focus();
        el.select?.();
        return true;
      }
      return false;
    };
    return registerZoneActions("projects", {
      n: () => {
        setNewProjectOpen(true);
        return true;
      },
      r: () => {
        void refreshWorkspaceRef.current();
        return true;
      },
      s: focusSearchInput,
      "/": focusSearchInput,
    });
  }, [expanded]);

  const countAffectedTabsForProject = (projectId: string): number => {
    const pFiles = projectFilesMap.get(projectId) || [];
    if (pFiles.length === 0 || tabs.size === 0) return 0;
    const normSet = new Set(pFiles.map((f) => normPath(f.filePath)).filter(Boolean));
    let count = 0;
    tabs.forEach((t) => {
      const tp =
        t.canonicalPath ||
        (t.dsPath ? getCanonicalPathFromDSPath(t.dsPath) : "");
      if (tp && normSet.has(normPath(tp))) {
        count++;
      }
    });
    return count;
  };

  const totalProjectsCount = projects.length;
  const totalFilesCount = useMemo(
    () =>
      projects.reduce(
        (sum, p) =>
          sum + (projectFilesMap.get(p.projectId)?.length ?? p.fileCount ?? 0),
        0
      ),
    [projects, projectFilesMap]
  );
  const totalOpenTabsCount = tabs.size;

  const computeWorkspaceCacheSummary = async () => {
    const rawFallbackBytes = projects.reduce(
      (sum, p) => sum + (Number(p.totalBytes) || 0),
      0
    );
    setAllCacheFormattedSize(formatFileBytes(rawFallbackBytes));
    try {
      const results = await Promise.all(
        projects.map((p) => pwManager.getCacheSize(p.projectId))
      );
      const totalBytes = results.reduce(
        (sum, info) => sum + (Number(info?.totalBytes) || 0),
        0
      );
      if (isMountedRef.current) {
        setAllCacheFormattedSize(formatFileBytes(totalBytes));
      }
    } catch {
      // Keep fallback estimate
    }
  };

  const openDeleteProjectModal = async (proj: ProjectWorkspaceProject) => {
    const fileCount =
      projectFilesMap.get(proj.projectId)?.length ?? proj.fileCount ?? 0;
    const affectedTabCount = countAffectedTabsForProject(proj.projectId);
    const cacheInfo = proj.isOrphan
      ? { formattedSize: formatFileBytes(proj.totalBytes || 0) }
      : await pwManager.getCacheSize(proj.projectId);
    setDeleteTarget({
      projectId: proj.projectId,
      projectName: proj.projectName,
      fileCount,
      formattedSize: cacheInfo.formattedSize || "0 MB",
      affectedTabCount,
    });
  };

  const openPurgeProjectModal = async (proj: ProjectWorkspaceProject) => {
    const fileCount =
      projectFilesMap.get(proj.projectId)?.length ?? proj.fileCount ?? 0;
    const affectedTabCount = countAffectedTabsForProject(proj.projectId);
    const cacheInfo = await pwManager.getCacheSize(proj.projectId);
    setPurgeTarget({
      projectId: proj.projectId,
      projectName: proj.projectName,
      fileCount,
      formattedSize: cacheInfo.formattedSize || "0 MB",
      affectedTabCount,
    });
  };

  const openDeleteAllModal = () => {
    setDeleteAllConfirmText("");
    setDeleteAllOpen(true);
    void computeWorkspaceCacheSummary();
  };

  const openPurgeAllModal = () => {
    setPurgeAllOpen(true);
    void computeWorkspaceCacheSummary();
  };

  const handleProjectContextMenu = (
    project: ProjectWorkspaceProject,
    e: React.MouseEvent
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setProjectContextMenu({
      x: e.clientX,
      y: e.clientY,
      project,
    });
  };

  // Requirement R3: Strict 100% File-Name In-Memory Reactive Filtering
  const q = searchQuery.toLowerCase().trim();

  const filteredProjects = useMemo(() => {
    return projects
      .map((proj) => {
        const pFiles = projectFilesMap.get(proj.projectId) || [];
        // Strictly filter 100% on file name; NEVER match project name!
        const matchingFiles = q
          ? pFiles.filter((f) => f.fileName.toLowerCase().includes(q))
          : pFiles;

        const hasMatches = matchingFiles.length > 0;
        const shouldShow = !q || hasMatches;
        const isExpanded = pwManager.isProjectExpanded(proj.projectId);

        return {
          project: proj,
          files: matchingFiles,
          totalFileCount: pFiles.length,
          shouldShow,
          isExpanded: q ? true : isExpanded,
        };
      })
      .filter((p) => p.shouldShow);
  }, [projects, projectFilesMap, searchQuery]);

  const handleToggleProject = (projectId: string) => {
    pwManager.toggleProjectExpanded(projectId);
    pwManager.setActiveProject(projectId);
    forceUpdate();
  };

  const handleOpenFile = async (
    file: ProjectWorkspaceFile,
    options?: { forceDuplicate?: boolean }
  ) => {
    try {
      const dsPath: DataSourcePath = {
        sourceId: { providerName: "localfs", resourceId: file.filePath },
        path: ["."],
      };
      pwManager.setActiveProject(file.projectId);
      if (typeof tabActions.openTabForDataSource === "function") {
        const prevCursor =
          typeof document !== "undefined" ? document.body.style.cursor : "";
        if (typeof document !== "undefined") {
          document.body.style.cursor = "wait";
        }
        try {
          await tabActions.openTabForDataSource(dsPath, stateRef, {
            forceDuplicate: options?.forceDuplicate,
          });
        } finally {
          if (typeof document !== "undefined") {
            document.body.style.cursor = prevCursor || "default";
          }
        }
        return;
      }
      await actions.openDataSourcePath(dsPath, stateRef);
    } catch (err: any) {
      console.error(
        `[handleOpenFile] Error handling open file ${file?.fileName}:`,
        err?.stack || err
      );
    }
  };

  const handleCreateProjectSubmit = async () => {
    if (!newProjectName.trim()) return;
    try {
      await pwManager.createProject(newProjectName.trim());
      setNewProjectOpen(false);
      setNewProjectName("");
      refreshWorkspaceData();
    } catch (err) {
      console.error("Error creating project:", err);
    }
  };

  const handleExecuteDeleteProject = async () => {
    if (!deleteTarget) return;
    try {
      const deletedFiles = await pwManager.getProjectFiles(deleteTarget.projectId);
      const deletedCanons = deletedFiles
        .filter((f) => Boolean(f.filePath))
        .map((f) =>
          getCanonicalPathFromDSPath({
            sourceId: { providerName: "localfs", resourceId: f.filePath },
            path: ["."],
          })
        );

      if (typeof tabActions.closeTabsForCanonicalPaths === "function") {
        await tabActions.closeTabsForCanonicalPaths(deletedCanons, stateRef);
      } else {
        const curState = mutableGet(stateRef);
        if (curState.viewState?.dsPath) {
          const curCanon = getCanonicalPathFromDSPath(curState.viewState.dsPath);
          const isCurFileDeleted = deletedFiles.some(
            (f) => f.filePath && normPath(f.filePath) === normPath(curCanon)
          );
          if (isCurFileDeleted) {
            await awaitableUpdate_(stateRef, (st: AppState) => st.set("viewState", null) as AppState);
          }
        }
      }
      await pwManager.deleteProject(deleteTarget.projectId);
      setDeleteTarget(null);
      refreshWorkspaceData();
    } catch (err) {
      console.error("Error deleting project:", err);
    }
  };

  const handleExecutePurgeCache = async () => {
    if (!purgeTarget) return;
    try {
      await pwManager.purgeProjectCache(purgeTarget.projectId);
      setPurgeTarget(null);
      refreshWorkspaceData();
    } catch (err) {
      console.error("Error purging project cache:", err);
    }
  };

  const handleRenameProjectSubmit = async () => {
    const trimmed = renameNewName.trim();
    if (!renameTarget || !trimmed || trimmed === renameTarget.currentName) return;
    try {
      await pwManager.renameProject(renameTarget.projectId, trimmed);
      setRenameTarget(null);
      setRenameNewName("");
      refreshWorkspaceData();
    } catch (err) {
      console.error("Error renaming project:", err);
    }
  };

  const handleExecutePurgeAllCache = async () => {
    try {
      const ws = await pwManager.getWorkspace();
      for (const proj of ws.projects) {
        await pwManager.purgeProjectCache(proj.projectId);
      }
      setPurgeAllOpen(false);
      refreshWorkspaceData();
    } catch (err) {
      console.error("Error purging all project caches:", err);
    }
  };

  const handleExecuteDeleteAllProjects = async () => {
    if (deleteAllConfirmText.trim() !== "DELETE") return;
    try {
      const curState = mutableGet(stateRef);
      const curTabs = readTabs(curState);
      const allCanonsSet = new Set<string>();
      curTabs.forEach((t) => {
        if (t.canonicalPath) {
          allCanonsSet.add(t.canonicalPath);
        } else if (t.dsPath) {
          allCanonsSet.add(getCanonicalPathFromDSPath(t.dsPath));
        }
      });
      if (curState.viewState?.dsPath) {
        allCanonsSet.add(getCanonicalPathFromDSPath(curState.viewState.dsPath));
      }
      projectFilesMap.forEach((files) => {
        for (const f of files) {
          if (f.filePath) {
            allCanonsSet.add(
              getCanonicalPathFromDSPath({
                sourceId: { providerName: "localfs", resourceId: f.filePath },
                path: ["."],
              })
            );
          }
        }
      });

      if (typeof tabActions.closeTabsForCanonicalPaths === "function") {
        await tabActions.closeTabsForCanonicalPaths(Array.from(allCanonsSet), stateRef);
      } else if (curState.viewState) {
        await awaitableUpdate_(stateRef, (st: AppState) => st.set("viewState", null) as AppState);
      }
      await pwManager.deleteAllProjects();
      setDeleteAllConfirmText("");
      setDeleteAllOpen(false);
      refreshWorkspaceData();
    } catch (err) {
      console.error("Error deleting all projects:", err);
    }
  };

  const addFilesToProject = async (proj: ProjectWorkspaceProject) => {
    try {
      const bridge = getHostBridge();
      const chosen = await bridge.showOpenDialog({
        title: `Add files to ${proj.projectName}`,
        multiple: true,
      });
      if (chosen && chosen.length > 0) {
        pwManager.setProjectExpanded(proj.projectId, true);
        await pwManager.setActiveProject(proj.projectId);
        await pwManager.addFilesToProject(proj.projectId, chosen);
        await refreshWorkspaceData();
        if (!mutableGet(stateRef).viewState && chosen[0]) {
          await actions.openDataSourcePath(
            {
              sourceId: { providerName: "localfs", resourceId: chosen[0] },
              path: ["."],
            },
            stateRef
          );
        }
      }
    } catch (err) {
      console.error("Error adding files:", err);
    }
  };

  const addFolderToProject = async (proj: ProjectWorkspaceProject) => {
    try {
      const bridge = getHostBridge();
      const chosen = await bridge.showOpenDialog({
        title: `Add folder to ${proj.projectName}`,
        directory: true,
      });
      const folderPath = Array.isArray(chosen)
        ? chosen[0]
        : typeof chosen === "string"
          ? chosen
          : null;
      if (folderPath) {
        pwManager.setProjectExpanded(proj.projectId, true);
        await pwManager.setActiveProject(proj.projectId);
        const addedPaths = await pwManager.addFolderToProject(proj.projectId, folderPath);
        await refreshWorkspaceData();
        if (!mutableGet(stateRef).viewState && addedPaths && addedPaths.length > 0) {
          await actions.openDataSourcePath(
            {
              sourceId: { providerName: "localfs", resourceId: addedPaths[0] },
              path: ["."],
            },
            stateRef
          );
        }
      }
    } catch (err) {
      console.error("Error adding folder:", err);
    }
  };

  const projectMenuItems: TuiContextMenuItem[] = projectContextMenu
    ? !projectContextMenu.project.isOrphan
      ? [
          {
            id: "add-files",
            icon: "plus",
            label: "Add files to project...",
            onSelect: () => void addFilesToProject(projectContextMenu.project),
          },
          {
            id: "add-folder",
            icon: "folder-open",
            label: "Add folder to project...",
            onSelect: () => void addFolderToProject(projectContextMenu.project),
          },
          {
            id: "rename-project",
            icon: "edit",
            label: "Rename project...",
            onSelect: () => {
              const proj = projectContextMenu.project;
              setRenameTarget({
                projectId: proj.projectId,
                currentName: proj.projectName,
              });
              setRenameNewName(proj.projectName);
            },
          },
          {
            id: "purge-cache",
            icon: "clean",
            label: "Purge Parquet cache",
            onSelect: () => void openPurgeProjectModal(projectContextMenu.project),
          },
          {
            id: "delete-project",
            icon: "trash",
            danger: true,
            dividerBefore: true,
            label: "Delete project and cache",
            onSelect: () => void openDeleteProjectModal(projectContextMenu.project),
          },
        ]
      : [
          {
            id: "move-orphan",
            icon: "inheritance",
            label: "Move all to active project",
            onSelect: async () => {
              await pwManager.moveOrphanFilesToProject(activeProjectId);
              refreshWorkspaceData();
            },
          },
          {
            id: "purge-orphan-cache",
            icon: "clean",
            label: "Purge Parquet cache",
            onSelect: () => void openPurgeProjectModal(projectContextMenu.project),
          },
          {
            id: "delete-orphan",
            icon: "trash",
            danger: true,
            dividerBefore: true,
            label: "Delete legacy project",
            onSelect: () => void openDeleteProjectModal(projectContextMenu.project),
          },
        ]
    : [];

  const workspaceMenuItems: TuiContextMenuItem[] = [
    {
      id: "refresh-workspace",
      icon: "refresh",
      label: "Refresh workspace",
      shortcut: "r",
      onSelect: () => void refreshWorkspaceData(),
    },
    {
      id: "clear-all-cache",
      icon: "clean",
      label: "Clear all Parquet cache",
      onSelect: openPurgeAllModal,
    },
    {
      id: "delete-all-projects",
      icon: "trash",
      danger: true,
      dividerBefore: true,
      label: "Delete all projects",
      onSelect: openDeleteAllModal,
    },
  ];

  const handleOpenWorkspaceMenu = (e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    setProjectContextMenu(null);
    if (!workspaceMenuOpen) {
      const targetEl = workspaceMenuBtnRef.current || (e.currentTarget as HTMLElement | null);
      const rect = targetEl?.getBoundingClientRect?.();
      if (rect) {
        setWorkspaceMenuPos({
          x: Math.max(8, Math.round(rect.left)),
          y: Math.max(8, Math.round(rect.bottom + 4)),
        });
      }
    }
    setWorkspaceMenuOpen((prev) => !prev);
  };

  const deleteAllDisabled = deleteAllConfirmText.trim() !== "DELETE";
  const deleteAllValidationId = `${idPrefix}-delete-all-validation`;
  const createProjectDisabled = !newProjectName.trim();
  const newProjectValidationId = `${idPrefix}-new-project-validation`;
  const renameTrimmed = renameNewName.trim();
  const renameEmpty = renameTrimmed.length === 0;
  const renameUnchanged = renameTrimmed === renameTarget?.currentName;
  const renameDisabled = renameEmpty || renameUnchanged;
  const renameValidationId = `${idPrefix}-rename-project-validation`;

  return (
    <Sidebar expanded={expanded} zone="projects" ariaLabel="Projects workspace">
      <div className="project-workspace-header">
        <div className="project-header-top-row">
          <h2 className="project-header-title" style={{ margin: 0 }}>
            <span>Projects</span>
            <KeyBadge keys="1" group="data" scope="landmark" />
          </h2>
          <div className="project-header-actions">
            <Button
              className="project-toolbar-btn pulex-toolbar-badge-btn"
              icon="plus"
              minimal={true}
              small={true}
              aria-label="New project (n)"
              title="New project (n)"
              rightIcon={<KeyBadge keys="n" group="data" scope="local" zone="projects" />}
              onClick={() => setNewProjectOpen(true)}
            />
            <Button
              elementRef={workspaceMenuBtnRef}
              className="project-toolbar-btn"
              icon="more"
              minimal={true}
              small={true}
              aria-label="Workspace actions"
              title="Workspace actions"
              aria-haspopup="menu"
              aria-expanded={workspaceMenuOpen}
              onClick={handleOpenWorkspaceMenu}
            />
          </div>
        </div>

        <label htmlFor="pulex-project-file-search" className="sr-only">
          Filter project files
        </label>
        <InputGroup
          id="pulex-project-file-search"
          inputRef={searchInputRef}
          className="project-search-input"
          leftIcon="search"
          small={true}
          placeholder="Filter files..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          rightElement={
            searchQuery ? (
              <Button
                icon="cross"
                minimal={true}
                small={true}
                aria-label="Clear file filter"
                title="Clear file filter"
                onClick={() => setSearchQuery("")}
              />
            ) : (
              <span className="pulex-input-key-hint">
                <KeyBadge keys="s" group="data" scope="local" zone="projects" />
              </span>
            )
          }
        />
      </div>

      <div className="project-workspace-body">
        {workspaceError && (
          <div className="pulex-query-error-banner pulex-prose-measure" role="alert">
            <span>{workspaceError}</span>
            <Button
              small={true}
              icon="refresh"
              aria-label="Retry loading workspace"
              onClick={() => void refreshWorkspaceData()}
            >
              Retry
            </Button>
          </div>
        )}
        {filteredProjects.length === 0 ? (
          <div className="project-search-empty pulex-prose-measure">
            {q
              ? `No files matching "${searchQuery}"`
              : "No projects available"}
          </div>
        ) : (
          filteredProjects.map(({ project, files, isExpanded }) => {
            const isActive = project.projectId === (activeProjectId || projects[0]?.projectId || "");
            const headerButtonId = `${idPrefix}-proj-btn-${project.projectId}`;
            const panelId = `${idPrefix}-proj-panel-${project.projectId}`;
            return (
              <div
                key={project.projectId}
                className={`project-accordion-section ${isExpanded ? "is-expanded" : "is-collapsed"}`}
              >
                <div
                  className="project-accordion-header"
                  tabIndex={-1}
                  onClick={() => handleToggleProject(project.projectId)}
                >
                  <ProjectNodeLabel
                    project={project}
                    isActive={isActive}
                    isExpanded={isExpanded}
                    headerButtonId={headerButtonId}
                    panelId={panelId}
                    onToggle={() => handleToggleProject(project.projectId)}
                    onRenameCommit={async (newName) => {
                      await pwManager.renameProject(project.projectId, newName);
                      refreshWorkspaceData();
                    }}
                    onAddFile={(e) => {
                      e.stopPropagation();
                      void addFilesToProject(project);
                    }}
                    onMoreActions={(e) => {
                      e.stopPropagation();
                      setWorkspaceMenuOpen(false);
                      const rect = (e.currentTarget as HTMLElement)?.getBoundingClientRect?.();
                      setProjectContextMenu({
                        x: rect ? Math.max(8, Math.round(rect.left)) : e.clientX || 180,
                        y: rect ? Math.max(8, Math.round(rect.bottom + 4)) : e.clientY || 120,
                        project,
                      });
                    }}
                    onMoveOrphan={async (e) => {
                      e.stopPropagation();
                      await pwManager.moveOrphanFilesToProject(activeProjectId);
                      refreshWorkspaceData();
                    }}
                    onContextMenu={(e) => handleProjectContextMenu(project, e)}
                  />
                </div>

                {isExpanded && (
                  <div
                    id={panelId}
                    role="region"
                    aria-labelledby={headerButtonId}
                    className="project-accordion-content"
                  >
                    <ProjectFilesTable
                      files={files}
                      activeFilePath={activeFilePath}
                      onOpenFile={(file) => void handleOpenFile(file)}
                      onDuplicateFile={(file) =>
                        void handleOpenFile(file, { forceDuplicate: true })
                      }
                      stateRef={stateRef}
                    />
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Workspace Overflow Actions Menu */}
      <TuiContextMenuShell
        isOpen={workspaceMenuOpen}
        x={workspaceMenuPos.x}
        y={workspaceMenuPos.y}
        ariaLabel="Workspace actions"
        className="toad-project-context-menu"
        restoreFocusRef={workspaceMenuBtnRef}
        onClose={() => setWorkspaceMenuOpen(false)}
        items={workspaceMenuItems}
      />

      {/* Right-click / Overflow Project Context Menu */}
      <TuiContextMenuShell
        isOpen={projectContextMenu !== null}
        x={projectContextMenu?.x ?? 0}
        y={projectContextMenu?.y ?? 0}
        ariaLabel="Project actions"
        className="toad-project-context-menu"
        header={projectContextMenu?.project.projectName}
        onClose={() => setProjectContextMenu(null)}
        items={projectMenuItems}
      />

      {/* Confirm Delete All Projects Dialog (Level 3 typed DELETE) */}
      <TuiModalShell
        isOpen={deleteAllOpen}
        onClose={() => {
          setDeleteAllConfirmText("");
          setDeleteAllOpen(false);
        }}
        role="alertdialog"
        variant="confirm-danger"
        title="Delete all projects"
        descriptionId="pulex-delete-all-desc"
      >
        <div className={Classes.DIALOG_BODY}>
          <p id="pulex-delete-all-desc" className="pulex-prose-measure">
            This permanently deletes {totalProjectsCount}{" "}
            {totalProjectsCount === 1 ? "project" : "projects"}, {totalFilesCount}{" "}
            {totalFilesCount === 1 ? "file" : "files"} ({allCacheFormattedSize} cache), and
            closes {totalOpenTabsCount} open {totalOpenTabsCount === 1 ? "tab" : "tabs"}.
            It resets the Parquet ledger and recreates a clean Untitled-1 project. Original
            source files on disk are not modified.
          </p>
          <div style={{ marginTop: "10px" }}>
            <label
              htmlFor="pulex-delete-all-confirm-input"
              style={{ display: "block", marginBottom: "6px", fontSize: "12px" }}
            >
              Type <strong>DELETE</strong> to confirm:
            </label>
            <input
              id="pulex-delete-all-confirm-input"
              type="text"
              className="pulex-confirm-danger-input"
              value={deleteAllConfirmText}
              onChange={(e) => setDeleteAllConfirmText(e.target.value)}
              placeholder="DELETE"
              autoComplete="off"
              aria-describedby={deleteAllDisabled ? deleteAllValidationId : undefined}
            />
            {deleteAllDisabled && (
              <div
                id={deleteAllValidationId}
                className="pulex-inline-validation"
                role="status"
                aria-live="polite"
              >
                {deleteAllConfirmText.trim().length === 0
                  ? "Type DELETE above to enable project deletion."
                  : "Confirmation text must match DELETE in uppercase."}
              </div>
            )}
          </div>
        </div>
        <div className={Classes.DIALOG_FOOTER}>
          <div className={Classes.DIALOG_FOOTER_ACTIONS}>
            <Button
              data-pulex-modal-cancel="true"
              onClick={() => {
                setDeleteAllConfirmText("");
                setDeleteAllOpen(false);
              }}
            >
              Cancel
            </Button>
            <Button
              intent={Intent.DANGER}
              className={deleteAllDisabled ? "bp4-disabled" : undefined}
              aria-disabled={deleteAllDisabled ? "true" : undefined}
              aria-describedby={deleteAllDisabled ? deleteAllValidationId : undefined}
              onClick={() => {
                if (deleteAllDisabled) return;
                void handleExecuteDeleteAllProjects();
              }}
            >
              Delete all projects
            </Button>
          </div>
        </div>
      </TuiModalShell>

      {/* Confirm Purge All Cache Dialog */}
      <TuiModalShell
        isOpen={purgeAllOpen}
        onClose={() => setPurgeAllOpen(false)}
        role="alertdialog"
        variant="confirm-danger"
        title="Clear all Parquet cache"
        descriptionId="pulex-purge-all-desc"
      >
        <div className={Classes.DIALOG_BODY}>
          <p id="pulex-purge-all-desc" className="pulex-prose-measure">
            Clearing all Parquet caches affects {totalProjectsCount}{" "}
            {totalProjectsCount === 1 ? "project" : "projects"}, {totalFilesCount}{" "}
            {totalFilesCount === 1 ? "file" : "files"} ({allCacheFormattedSize} cache), and{" "}
            {totalOpenTabsCount} open {totalOpenTabsCount === 1 ? "tab" : "tabs"}.
            Temporary cache files will be purged and ingestion states reset. Original source
            files on disk are not changed.
          </p>
        </div>
        <div className={Classes.DIALOG_FOOTER}>
          <div className={Classes.DIALOG_FOOTER_ACTIONS}>
            <Button data-pulex-modal-cancel="true" onClick={() => setPurgeAllOpen(false)}>
              Cancel
            </Button>
            <Button intent={Intent.WARNING} onClick={handleExecutePurgeAllCache}>
              Clear all cache
            </Button>
          </div>
        </div>
      </TuiModalShell>

      {/* New Project Dialog */}
      <TuiModalShell
        isOpen={newProjectOpen}
        onClose={() => setNewProjectOpen(false)}
        role="dialog"
        title="Create new project"
        descriptionId="pulex-new-project-desc"
      >
        <div className={Classes.DIALOG_BODY}>
          <label
            id="pulex-new-project-desc"
            htmlFor="pulex-new-project-name"
            className="pulex-prose-measure"
            style={{ display: "block", marginBottom: "8px" }}
          >
            Enter a name for the new analysis project:
          </label>
          <InputGroup
            id="pulex-new-project-name"
            autoFocus={true}
            placeholder="e.g. Incident-2026, Threat-Hunting"
            value={newProjectName}
            onChange={(e) => setNewProjectName(e.target.value)}
            aria-describedby={createProjectDisabled ? newProjectValidationId : undefined}
            onKeyDown={(e) => {
              if (e.key === "Enter" && newProjectName.trim()) {
                handleCreateProjectSubmit();
              }
            }}
          />
          {createProjectDisabled && (
            <div
              id={newProjectValidationId}
              className="pulex-inline-validation"
              role="status"
              aria-live="polite"
            >
              Enter a project name to enable creation.
            </div>
          )}
        </div>
        <div className={Classes.DIALOG_FOOTER}>
          <div className={Classes.DIALOG_FOOTER_ACTIONS}>
            <Button onClick={() => setNewProjectOpen(false)}>Cancel</Button>
            <Button
              intent={Intent.PRIMARY}
              className={createProjectDisabled ? "bp4-disabled" : undefined}
              aria-disabled={createProjectDisabled ? "true" : undefined}
              aria-describedby={createProjectDisabled ? newProjectValidationId : undefined}
              onClick={() => {
                if (createProjectDisabled) return;
                void handleCreateProjectSubmit();
              }}
            >
              Create project
            </Button>
          </div>
        </div>
      </TuiModalShell>

      {/* Rename Project Dialog */}
      <TuiModalShell
        isOpen={renameTarget !== null}
        onClose={() => setRenameTarget(null)}
        role="dialog"
        title="Rename project"
        descriptionId="pulex-rename-project-desc"
      >
        <div className={Classes.DIALOG_BODY}>
          <label
            id="pulex-rename-project-desc"
            htmlFor="pulex-rename-project-name"
            className="pulex-prose-measure"
            style={{ display: "block", marginBottom: "8px" }}
          >
            Enter a new name for project <strong>{renameTarget?.currentName}</strong>:
          </label>
          <InputGroup
            id="pulex-rename-project-name"
            autoFocus={true}
            placeholder="e.g. Incident-2026, Threat-Hunting"
            value={renameNewName}
            onChange={(e) => setRenameNewName(e.target.value)}
            aria-describedby={renameDisabled ? renameValidationId : undefined}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                renameNewName.trim() &&
                renameNewName.trim() !== renameTarget?.currentName
              ) {
                handleRenameProjectSubmit();
              }
            }}
          />
          {renameDisabled && (
            <div
              id={renameValidationId}
              className="pulex-inline-validation"
              role="status"
              aria-live="polite"
            >
              {renameEmpty
                ? "Project name cannot be empty."
                : "Enter a name different from the current project name."}
            </div>
          )}
        </div>
        <div className={Classes.DIALOG_FOOTER}>
          <div className={Classes.DIALOG_FOOTER_ACTIONS}>
            <Button onClick={() => setRenameTarget(null)}>Cancel</Button>
            <Button
              intent={Intent.PRIMARY}
              className={renameDisabled ? "bp4-disabled" : undefined}
              aria-disabled={renameDisabled ? "true" : undefined}
              aria-describedby={renameDisabled ? renameValidationId : undefined}
              onClick={() => {
                if (renameDisabled) return;
                void handleRenameProjectSubmit();
              }}
            >
              Rename
            </Button>
          </div>
        </div>
      </TuiModalShell>

      {/* Confirm Delete Project Dialog */}
      <TuiModalShell
        isOpen={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        role="alertdialog"
        variant="confirm-danger"
        title="Delete project and cascade cache cleanup"
        descriptionId="pulex-delete-project-desc"
      >
        <div className={Classes.DIALOG_BODY}>
          <p id="pulex-delete-project-desc" className="pulex-prose-measure">
            Deleting project <strong>{deleteTarget?.projectName}</strong> removes{" "}
            {deleteTarget?.fileCount ?? 0}{" "}
            {(deleteTarget?.fileCount ?? 0) === 1 ? "file" : "files"} (
            {deleteTarget?.formattedSize || "0 MB"} cache) and closes{" "}
            {deleteTarget?.affectedTabCount ?? 0} open{" "}
            {(deleteTarget?.affectedTabCount ?? 0) === 1 ? "tab" : "tabs"}. Original source
            files on disk are not affected.
          </p>
        </div>
        <div className={Classes.DIALOG_FOOTER}>
          <div className={Classes.DIALOG_FOOTER_ACTIONS}>
            <Button data-pulex-modal-cancel="true" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button intent={Intent.DANGER} onClick={handleExecuteDeleteProject}>
              Delete project
            </Button>
          </div>
        </div>
      </TuiModalShell>

      {/* Confirm Purge Cache Dialog */}
      <TuiModalShell
        isOpen={purgeTarget !== null}
        onClose={() => setPurgeTarget(null)}
        role="alertdialog"
        variant="confirm-danger"
        title="Purge project Parquet cache"
        descriptionId="pulex-purge-project-desc"
      >
        <div className={Classes.DIALOG_BODY}>
          <p id="pulex-purge-project-desc" className="pulex-prose-measure">
            Purging Parquet cache for project <strong>{purgeTarget?.projectName}</strong>{" "}
            clears {purgeTarget?.fileCount ?? 0}{" "}
            {(purgeTarget?.fileCount ?? 0) === 1 ? "file" : "files"} (
            {purgeTarget?.formattedSize || "0 MB"} cache) affecting{" "}
            {purgeTarget?.affectedTabCount ?? 0} open{" "}
            {(purgeTarget?.affectedTabCount ?? 0) === 1 ? "tab" : "tabs"}. Original data on
            disk is not changed.
          </p>
        </div>
        <div className={Classes.DIALOG_FOOTER}>
          <div className={Classes.DIALOG_FOOTER_ACTIONS}>
            <Button data-pulex-modal-cancel="true" onClick={() => setPurgeTarget(null)}>
              Cancel
            </Button>
            <Button intent={Intent.WARNING} onClick={handleExecutePurgeCache}>
              Purge cache
            </Button>
          </div>
        </div>
      </TuiModalShell>
    </Sidebar>
  );
};

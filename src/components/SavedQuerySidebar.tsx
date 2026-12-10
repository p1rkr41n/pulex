import * as React from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@blueprintjs/core";
import * as reltab from "reltab";
import { Sidebar } from "./Sidebar";
import { pushUndoToast } from "./BackgroundJobStack";
import { registerZoneActions } from "../keyboardNav";
import {
  DraggedQueryBlockPayload,
  FilterPreset,
  QUERY_BLOCK_DRAG_MIME,
  QUERY_BLOCK_POINTER_CANCEL_EVENT,
  QUERY_BLOCK_POINTER_DROP_EVENT,
  QUERY_BLOCK_POINTER_MOVE_EVENT,
  checkPresetSchemaCompatibility,
  deleteUserFilterPreset,
  exportFilterPresetsJson,
  getAllFilterPresets,
  importFilterPresetsJson,
  saveUserFilterPreset,
  serializeQueryBlockDragPayload,
  setActiveDraggedQueryBlock,
  subscribeFilterPresets,
  suggestPresetNameFromSql,
  validateQueryBlockSql,
} from "../utils/filterPresets";

export interface SavedQuerySidebarProps {
  expanded: boolean;
  schema: reltab.Schema | null;
  filterOpen: boolean;
  hasDataset: boolean;
  activeFilterSql?: string;
  getCurrentFilterSql?: () => string;
  onInsertBlock: (
    preset: FilterPreset,
    mode?: "append" | "replace",
    joinOp?: "AND" | "OR"
  ) => void;
  onEnsureFilterOpen?: () => void;
  onClose?: () => void;
}

type ScopeFilter = "all" | "custom" | "builtin";

export const SavedQuerySidebar: React.FC<SavedQuerySidebarProps> = ({
  expanded,
  schema,
  filterOpen,
  hasDataset,
  activeFilterSql = "",
  getCurrentFilterSql,
  onInsertBlock,
  onEnsureFilterOpen,
  onClose,
}) => {
  const [presetsVersion, setPresetsVersion] = useState<number>(0);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [scope, setScope] = useState<ScopeFilter>("all");
  const [composerOpen, setComposerOpen] = useState<boolean>(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState<string>("");
  const [draftSql, setDraftSql] = useState<string>("");
  const [draftTags, setDraftTags] = useState<string>("");
  const [composerError, setComposerError] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState<boolean>(false);
  const [importText, setImportText] = useState<string>("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragGhost, setDragGhost] = useState<{
    label: string;
    x: number;
    y: number;
  } | null>(null);
  const pointerDragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      pointerDragCleanupRef.current?.();
    };
  }, []);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputId = useId();
  const nameInputId = useId();
  const sqlInputId = useId();
  const tagsInputId = useId();
  const importInputId = useId();
  const composerErrId = useId();

  useEffect(() => {
    return subscribeFilterPresets(() => {
      setPresetsVersion((v) => v + 1);
    });
  }, []);

  useEffect(() => {
    if (!expanded) {
      return;
    }
    return registerZoneActions("queries", {
      s: () => {
        searchInputRef.current?.focus();
        return true;
      },
      n: () => {
        setEditingId(null);
        setDraftName("");
        setDraftSql("");
        setDraftTags("");
        setComposerError(null);
        setImportOpen(false);
        setComposerOpen(true);
        setTimeout(() => nameInputRef.current?.focus(), 0);
        return true;
      },
    });
  }, [expanded]);

  const allPresets = useMemo(() => {
    void presetsVersion;
    return getAllFilterPresets();
  }, [presetsVersion]);

  const counts = useMemo(() => {
    let custom = 0;
    let builtin = 0;
    for (const p of allPresets) {
      if (p.isBuiltIn) builtin++;
      else custom++;
    }
    return { all: allPresets.length, custom, builtin };
  }, [allPresets]);

  const filteredPresets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allPresets.filter((p) => {
      if (scope === "custom" && p.isBuiltIn) return false;
      if (scope === "builtin" && !p.isBuiltIn) return false;
      if (!q) return true;
      const inName = p.name.toLowerCase().includes(q);
      const inSql = p.sql.toLowerCase().includes(q);
      const inDesc = Boolean(p.description && p.description.toLowerCase().includes(q));
      const inTags = Boolean(
        p.tags && p.tags.some((t) => t.toLowerCase().includes(q))
      );
      return inName || inSql || inDesc || inTags;
    });
  }, [allPresets, scope, searchQuery]);

  if (!expanded) {
    return (
      <Sidebar
        expanded={false}
        zone="queries"
        initialWidth={320}
        minWidth={240}
        className="pulex-saved-query-sidebar-shell"
        ariaLabel="Saved query blocks"
      >
        {null}
      </Sidebar>
    );
  }

  const openNewComposer = (prefillSql: string = "", prefillName: string = "") => {
    setEditingId(null);
    setDraftName(prefillName);
    setDraftSql(prefillSql);
    setDraftTags("");
    setComposerError(null);
    setImportOpen(false);
    setComposerOpen(true);
    setTimeout(() => nameInputRef.current?.focus(), 0);
  };

  const openEditComposer = (preset: FilterPreset) => {
    setEditingId(preset.id);
    setDraftName(preset.name);
    setDraftSql(preset.sql);
    setDraftTags((preset.tags || []).join(", "));
    setComposerError(null);
    setImportOpen(false);
    setComposerOpen(true);
    setTimeout(() => nameInputRef.current?.focus(), 0);
  };

  const openDuplicateComposer = (preset: FilterPreset) => {
    setEditingId(null);
    setDraftName(`${preset.name} (Copy)`);
    setDraftSql(preset.sql);
    setDraftTags((preset.tags || []).join(", "));
    setComposerError(null);
    setImportOpen(false);
    setComposerOpen(true);
    setTimeout(() => nameInputRef.current?.focus(), 0);
  };

  const handleSaveActiveFilter = () => {
    const liveSql = (getCurrentFilterSql?.() || activeFilterSql || "").trim();
    if (!liveSql) {
      setFeedback("No active filter condition to save yet. Enter SQL below.");
      openNewComposer("", "");
      return;
    }
    const suggested = suggestPresetNameFromSql(liveSql, schema);
    openNewComposer(liveSql, suggested);
  };

  const handleSaveComposer = (e: React.FormEvent) => {
    e.preventDefault();
    const sqlErr = validateQueryBlockSql(draftSql);
    if (sqlErr) {
      setComposerError(sqlErr);
      return;
    }
    const cleanSql = draftSql.trim();
    const cleanName =
      draftName.trim() || suggestPresetNameFromSql(cleanSql, schema);
    const parsedTags = draftTags
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    saveUserFilterPreset({
      id: editingId || undefined,
      name: cleanName,
      sql: cleanSql,
      tags: parsedTags.length > 0 ? parsedTags : undefined,
    });
    setComposerError(null);
    setComposerOpen(false);
    setEditingId(null);
    setFeedback(
      editingId
        ? `Updated query block "${cleanName}".`
        : `Saved query block "${cleanName}".`
    );
  };

  const handleDeleteBlock = (preset: FilterPreset) => {
    if (preset.isBuiltIn) return;
    deleteUserFilterPreset(preset.id);
    setFeedback(`Deleted query block "${preset.name}".`);
    pushUndoToast({
      message: `Deleted "${preset.name}"`,
      actionLabel: "Undo",
      kind: "undo",
      onAction: () => {
        saveUserFilterPreset({
          id: preset.id,
          name: preset.name,
          sql: preset.sql,
          description: preset.description,
          tags: preset.tags,
          requiredColumns: preset.requiredColumns,
        });
        setFeedback(`Restored query block "${preset.name}".`);
      },
    });
  };

  const handleExportBlocks = () => {
    const json = exportFilterPresetsJson();
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(json).catch(() => {});
      setFeedback("Copied custom query blocks JSON to clipboard.");
    } else {
      setFeedback("Prepared custom query blocks JSON.");
    }
  };

  const handleImportSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const res = importFilterPresetsJson(importText);
    if (res.imported.length > 0) {
      setImportText("");
      setImportOpen(false);
      setFeedback(`Imported ${res.imported.length} query block(s).`);
    } else {
      setFeedback(res.errors[0] || "No valid query blocks found in JSON.");
    }
  };

  const handleCardDragStart = (
    e: React.DragEvent<HTMLDivElement>,
    preset: FilterPreset
  ) => {
    const payload: DraggedQueryBlockPayload = {
      id: preset.id,
      name: preset.name,
      sql: preset.sql,
      description: preset.description,
      tags: preset.tags,
      requiredColumns: preset.requiredColumns,
      isBuiltIn: preset.isBuiltIn,
    };
    const serialized = serializeQueryBlockDragPayload(preset);
    if (e.dataTransfer) {
      e.dataTransfer.setData(QUERY_BLOCK_DRAG_MIME, serialized);
      e.dataTransfer.setData("text/plain", preset.sql);
      e.dataTransfer.effectAllowed = "copy";
    }
    setActiveDraggedQueryBlock(payload);
    setDraggingId(preset.id);
    if (hasDataset && !filterOpen) {
      onEnsureFilterOpen?.();
    }
  };

  const handleCardDragEnd = () => {
    setActiveDraggedQueryBlock(null);
    setDraggingId(null);
  };

  const startCardPointerDrag = (
    e: React.MouseEvent<HTMLDivElement>,
    preset: FilterPreset
  ) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest?.("button, input, textarea, select, a")) {
      return;
    }

    pointerDragCleanupRef.current?.();

    const payload: DraggedQueryBlockPayload = {
      id: preset.id,
      name: preset.name,
      sql: preset.sql,
      description: preset.description,
      tags: preset.tags,
      requiredColumns: preset.requiredColumns,
      isBuiltIn: preset.isBuiltIn,
    };

    const startX = e.clientX ?? 0;
    const startY = e.clientY ?? 0;
    let lastClientX = startX;
    let lastClientY = startY;
    let dragStarted = false;
    let cleanedUp = false;

    const dispatchPointerEvent = (type: string, clientX: number, clientY: number) => {
      if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") {
        return;
      }
      const ev =
        typeof CustomEvent === "function"
          ? new CustomEvent(type, {
              detail: { block: payload, clientX, clientY },
            })
          : ({ type, detail: { block: payload, clientX, clientY } } as any);
      window.dispatchEvent(ev);
    };

    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      if (typeof window !== "undefined") {
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
        window.removeEventListener("keydown", onKeyDown, true);
        window.removeEventListener("blur", onWindowBlur);
      }
      setDragGhost(null);
      setDraggingId(null);
      setActiveDraggedQueryBlock(null);
      pointerDragCleanupRef.current = null;
    };

    const onMouseMove = (moveEv: MouseEvent) => {
      const clientX = moveEv.clientX ?? lastClientX;
      const clientY = moveEv.clientY ?? lastClientY;
      lastClientX = clientX;
      lastClientY = clientY;

      if (!dragStarted) {
        if (
          Math.abs(clientX - startX) < 5 &&
          Math.abs(clientY - startY) < 5
        ) {
          return;
        }
        dragStarted = true;
        setActiveDraggedQueryBlock(payload);
        setDraggingId(preset.id);
        if (hasDataset && !filterOpen) {
          onEnsureFilterOpen?.();
        }
      }

      if (typeof moveEv.preventDefault === "function") {
        moveEv.preventDefault();
      }
      setDragGhost({ label: preset.name, x: clientX, y: clientY });
      dispatchPointerEvent(QUERY_BLOCK_POINTER_MOVE_EVENT, clientX, clientY);
    };

    const onMouseUp = (upEv: MouseEvent) => {
      const dropX = upEv.clientX ?? lastClientX;
      const dropY = upEv.clientY ?? lastClientY;
      const didDrag = dragStarted;
      cleanup();
      if (didDrag) {
        dispatchPointerEvent(QUERY_BLOCK_POINTER_DROP_EVENT, dropX, dropY);
      }
    };

    const onKeyDown = (keyEv: KeyboardEvent) => {
      if (keyEv.key === "Escape") {
        const didDrag = dragStarted;
        if (didDrag) {
          keyEv.preventDefault?.();
          keyEv.stopPropagation?.();
          (keyEv as any).stopImmediatePropagation?.();
          dispatchPointerEvent(
            QUERY_BLOCK_POINTER_CANCEL_EVENT,
            lastClientX,
            lastClientY
          );
        }
        cleanup();
      }
    };

    const onWindowBlur = () => {
      const didDrag = dragStarted;
      cleanup();
      if (didDrag) {
        dispatchPointerEvent(
          QUERY_BLOCK_POINTER_CANCEL_EVENT,
          lastClientX,
          lastClientY
        );
      }
    };

    if (typeof window !== "undefined") {
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
      window.addEventListener("keydown", onKeyDown, true);
      window.addEventListener("blur", onWindowBlur);
      pointerDragCleanupRef.current = cleanup;
    }
  };

  return (
    <Sidebar
      expanded={expanded}
      zone="queries"
      initialWidth={320}
      minWidth={240}
      className="pulex-saved-query-sidebar-shell"
      ariaLabel="Saved query blocks"
    >
      <section
        id="pulex-sidebar-queries"
        className="pulex-sq-panel"
        aria-labelledby="pulex-sq-heading"
      >
        <div className="pulex-sq-header">
          <div className="pulex-sq-title-wrap">
            <h3 id="pulex-sq-heading" className="pulex-sq-title">
              Saved Query Blocks
            </h3>
            <span className="pulex-sq-count" aria-label={`${counts.all} saved blocks`}>
              {counts.all}
            </span>
          </div>
          <div className="pulex-sq-header-actions">
            <Button
              type="button"
              small
              minimal
              icon="add"
              text="New"
              className="pulex-sq-new-btn"
              title="Create a new saved query block (n)"
              onClick={() => openNewComposer("", "")}
            />
            <Button
              type="button"
              small
              minimal
              icon="bookmark"
              text="Save active"
              className="pulex-sq-save-active-btn"
              disabled={!hasDataset}
              title={
                hasDataset
                  ? "Save active filter condition as a reusable query block"
                  : "Open a dataset to save an active filter"
              }
              onClick={handleSaveActiveFilter}
            />
            <Button
              type="button"
              small
              minimal
              icon="import"
              className="pulex-sq-icon-btn"
              aria-label="Import query blocks JSON"
              title="Import query blocks from JSON"
              onClick={() => {
                setImportOpen((v) => !v);
                setComposerOpen(false);
              }}
            />
            <Button
              type="button"
              small
              minimal
              icon="export"
              className="pulex-sq-icon-btn"
              aria-label="Export custom query blocks JSON"
              title="Copy custom query blocks JSON to clipboard"
              onClick={handleExportBlocks}
            />
            {onClose && (
              <Button
                type="button"
                small
                minimal
                icon="cross"
                className="pulex-sq-icon-btn"
                aria-label="Close saved query blocks"
                title="Close sidebar"
                onClick={onClose}
              />
            )}
          </div>
        </div>

        <div className="pulex-sq-controls">
          <div className="pulex-sq-search-wrap">
            <span className="bp4-icon bp4-icon-search pulex-sq-search-icon" aria-hidden="true" />
            <label htmlFor={searchInputId} className="sr-only">
              Search saved query blocks
            </label>
            <input
              id={searchInputId}
              ref={searchInputRef}
              type="text"
              className="pulex-sq-search-input"
              aria-label="Search saved query blocks"
              placeholder="Search blocks, SQL, or tags..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="pulex-sq-search-clear"
                aria-label="Clear block search"
                title="Clear search"
                onClick={() => setSearchQuery("")}
              >
                &times;
              </button>
            )}
          </div>

          <div
            className="pulex-sq-scope-tabs"
            role="tablist"
            aria-label="Query block scope"
          >
            {(
              [
                { id: "all", label: `All (${counts.all})` },
                { id: "custom", label: `Custom (${counts.custom})` },
                { id: "builtin", label: `Built-in (${counts.builtin})` },
              ] as Array<{ id: ScopeFilter; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={scope === tab.id}
                className={`pulex-sq-scope-tab${scope === tab.id ? " is-active" : ""}`}
                onClick={() => setScope(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {composerOpen && (
          <form className="pulex-sq-composer" onSubmit={handleSaveComposer}>
            <div className="pulex-sq-composer-field">
              <label htmlFor={nameInputId} className="pulex-sq-field-label">
                Block name
              </label>
              <input
                id={nameInputId}
                ref={nameInputRef}
                type="text"
                className="bp4-input bp4-small pulex-sq-input"
                placeholder="e.g. Suspicious PowerShell execution"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
              />
            </div>

            <div className="pulex-sq-composer-field">
              <label htmlFor={sqlInputId} className="pulex-sq-field-label">
                SQL WHERE condition
              </label>
              <textarea
                id={sqlInputId}
                className="bp4-input pulex-sq-textarea"
                rows={3}
                placeholder={'e.g. "EventID" IN (1, 4688) AND "CommandLine" ILIKE \'%-enc%\''}
                value={draftSql}
                aria-invalid={composerError ? true : undefined}
                aria-describedby={composerError ? composerErrId : undefined}
                onChange={(e) => {
                  setDraftSql(e.target.value);
                  if (composerError) setComposerError(null);
                }}
              />
            </div>

            <div className="pulex-sq-composer-field">
              <label htmlFor={tagsInputId} className="pulex-sq-field-label">
                Tags (comma-separated)
              </label>
              <input
                id={tagsInputId}
                type="text"
                className="bp4-input bp4-small pulex-sq-input"
                placeholder="sysmon, execution"
                value={draftTags}
                onChange={(e) => setDraftTags(e.target.value)}
              />
            </div>

            {composerError && (
              <div
                id={composerErrId}
                className="pulex-inline-validation"
                role="alert"
              >
                {composerError}
              </div>
            )}

            <div className="pulex-sq-composer-actions">
              <Button
                type="button"
                small
                minimal
                text="Cancel"
                onClick={() => {
                  setComposerOpen(false);
                  setEditingId(null);
                  setComposerError(null);
                }}
              />
              <Button
                type="submit"
                small
                intent="primary"
                text={editingId ? "Update block" : "Save block"}
              />
            </div>
          </form>
        )}

        {importOpen && (
          <form className="pulex-sq-composer" onSubmit={handleImportSubmit}>
            <div className="pulex-sq-composer-field">
              <label htmlFor={importInputId} className="pulex-sq-field-label">
                Paste query blocks JSON
              </label>
              <textarea
                id={importInputId}
                className="bp4-input pulex-sq-textarea"
                rows={3}
                placeholder='[{"name":"RDP logon","sql":"\"EventID\" = 4624"}]'
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
              />
            </div>
            <div className="pulex-sq-composer-actions">
              <Button
                type="button"
                small
                minimal
                text="Cancel"
                onClick={() => setImportOpen(false)}
              />
              <Button type="submit" small intent="primary" text="Import JSON" />
            </div>
          </form>
        )}

        {feedback && (
          <div className="pulex-sq-feedback" role="status" aria-live="polite">
            <span>{feedback}</span>
            <Button
              type="button"
              small
              minimal
              icon="cross"
              aria-label="Dismiss notice"
              onClick={() => setFeedback(null)}
            />
          </div>
        )}

        <div className="pulex-sq-hint">
          <span>
            {hasDataset
              ? "Drag any block into the filter below, or click Add."
              : "Open a dataset to insert or drop blocks into the filter."}
          </span>
          {hasDataset && !filterOpen && onEnsureFilterOpen && (
            <button
              type="button"
              className="pulex-sq-open-filter-link"
              onClick={onEnsureFilterOpen}
            >
              Open filter
            </button>
          )}
        </div>

        <div className="pulex-sq-list" role="list" aria-label="Saved query blocks list">
          {filteredPresets.length === 0 ? (
            <div className="pulex-sq-empty">
              {searchQuery.trim() ? (
                <>
                  <p className="pulex-sq-empty-title">
                    No blocks match &ldquo;{searchQuery.trim()}&rdquo;
                  </p>
                  <p className="pulex-sq-empty-desc">
                    Try another keyword or clear the search filter.
                  </p>
                  <Button
                    type="button"
                    small
                    minimal
                    text="Clear search"
                    onClick={() => setSearchQuery("")}
                  />
                </>
              ) : (
                <>
                  <p className="pulex-sq-empty-title">No custom query blocks yet</p>
                  <p className="pulex-sq-empty-desc">
                    Save recurring WHERE conditions or build blocks to drag into the filter.
                  </p>
                  <Button
                    type="button"
                    small
                    intent="primary"
                    icon="add"
                    text="Create block"
                    onClick={() => openNewComposer("", "")}
                  />
                </>
              )}
            </div>
          ) : (
            filteredPresets.map((preset) => {
              const compat = schema
                ? checkPresetSchemaCompatibility(preset, schema)
                : { compatible: true, missingCols: [] };
              const isDragging = draggingId === preset.id;

              return (
                <div
                  key={preset.id}
                  role="listitem"
                  tabIndex={0}
                  data-preset-id={preset.id}
                  className={`pulex-sq-card${isDragging ? " is-dragging" : ""}${
                    !compat.compatible ? " is-schema-mismatch" : ""
                  }`}
                  onMouseDown={(e) => startCardPointerDrag(e, preset)}
                  onDragStart={(e) => handleCardDragStart(e, preset)}
                  onDragEnd={handleCardDragEnd}
                  onKeyDown={(e) => {
                    if (
                      e.target === e.currentTarget &&
                      e.key === "Enter" &&
                      hasDataset
                    ) {
                      e.preventDefault();
                      onInsertBlock(preset, "append", "AND");
                    }
                  }}
                >
                  <div className="pulex-sq-card-top">
                    <span
                      className="pulex-sq-drag-handle"
                      aria-hidden="true"
                      title="Drag into bottom filter"
                    >
                      <span className="bp4-icon bp4-icon-drag-handle-vertical" />
                    </span>
                    <span className="pulex-sq-card-title" title={preset.name}>
                      {preset.name}
                    </span>
                    <span
                      className={`pulex-sq-origin-badge ${
                        preset.isBuiltIn ? "is-builtin" : "is-custom"
                      }`}
                    >
                      {preset.isBuiltIn ? "DFIR" : "Custom"}
                    </span>
                  </div>

                  <code className="pulex-sq-card-sql" title={preset.sql}>
                    {preset.sql}
                  </code>

                  <div className="pulex-sq-card-bottom">
                    <div className="pulex-sq-card-meta">
                      {!compat.compatible && compat.missingCols.length > 0 ? (
                        <span
                          className="pulex-sq-compat-warn"
                          title={`Missing columns in active dataset: ${compat.missingCols.join(
                            ", "
                          )}`}
                        >
                          Missing: {compat.missingCols.slice(0, 2).join(", ")}
                          {compat.missingCols.length > 2
                            ? ` +${compat.missingCols.length - 2}`
                            : ""}
                        </span>
                      ) : preset.tags && preset.tags.length > 0 ? (
                        preset.tags.slice(0, 2).map((tag) => (
                          <span key={tag} className="pulex-sq-tag">
                            {tag}
                          </span>
                        ))
                      ) : null}
                    </div>

                    <div className="pulex-sq-card-actions">
                      <Button
                        type="button"
                        small
                        minimal
                        icon="plus"
                        text="Add"
                        className="pulex-sq-add-btn"
                        disabled={!hasDataset}
                        title={
                          hasDataset
                            ? "Append query block into active filter"
                            : "Open a dataset to insert into filter"
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          onInsertBlock(preset, "append", "AND");
                        }}
                      />
                      <Button
                        type="button"
                        small
                        minimal
                        icon="play"
                        className="pulex-sq-apply-btn"
                        disabled={!hasDataset}
                        aria-label={`Apply ${preset.name}`}
                        title={
                          hasDataset
                            ? "Replace filter with this block and apply"
                            : "Open a dataset to apply filter"
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          onInsertBlock(preset, "replace");
                        }}
                      />
                      {preset.isBuiltIn ? (
                        <Button
                          type="button"
                          small
                          minimal
                          icon="duplicate"
                          className="pulex-sq-card-util-btn"
                          aria-label={`Duplicate ${preset.name}`}
                          title="Duplicate as editable custom block"
                          onClick={(e) => {
                            e.stopPropagation();
                            openDuplicateComposer(preset);
                          }}
                        />
                      ) : (
                        <>
                          <Button
                            type="button"
                            small
                            minimal
                            icon="edit"
                            className="pulex-sq-card-util-btn"
                            aria-label={`Edit ${preset.name}`}
                            title="Edit query block"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditComposer(preset);
                            }}
                          />
                          <Button
                            type="button"
                            small
                            minimal
                            intent="danger"
                            icon="trash"
                            className="pulex-sq-card-util-btn"
                            aria-label={`Delete ${preset.name}`}
                            title="Delete query block"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteBlock(preset);
                            }}
                          />
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
        {dragGhost && (
          <div
            className="pulex-sq-drag-ghost"
            aria-hidden="true"
            style={{
              left: `${dragGhost.x + 14}px`,
              top: `${dragGhost.y - 12}px`,
            }}
          >
            <span className="pulex-sq-drag-ghost-badge">BLOCK</span>
            <span className="pulex-sq-drag-ghost-label">{dragGhost.label}</span>
          </div>
        )}
      </section>
    </Sidebar>
  );
};

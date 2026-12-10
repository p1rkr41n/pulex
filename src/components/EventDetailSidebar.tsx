import * as React from "react";
import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { Button, InputGroup, Intent, Spinner, Tag } from "@blueprintjs/core";
import * as reltab from "reltab";
import { DataRow } from "../PagedDataView";
import { SimpleClipboard } from "./SimpleClipboard";
import {
  decodeForensicValue,
  scanForensicCapabilitiesBatch,
  hasTauriIpc,
  DecodeResult,
  DecodeType,
  ForensicCapabilities,
} from "../utils/ForensicDecoder";
import {
  FocusZone,
  getFocusZone,
  getGridNavController,
  isEditableTarget,
  isHintOverlayOpen,
  isKeymapOverlayOpen,
  registerZoneActions,
  setFocusZone,
  subscribeFocusZone,
} from "../keyboardNav";
import { KeyBadge } from "./KeyBadge";
import { PanelSplitter } from "./PanelSplitter";
import * as actions from "../actions";
import { StateRef } from "oneref";
import { AppState } from "../AppState";

export interface EventDetailSidebarProps {
  schema: reltab.Schema;
  rowData: DataRow | null;
  rowIndex: number | null;
  globalRowIndex?: number | null;
  isLoadingFullRow?: boolean;
  totalSchemaCols?: number;
  fullRowError?: string | null;
  onClose: () => void;
  clipboard?: SimpleClipboard;
  onAddFilter?: (
    cid: string,
    value: any,
    displayName: string,
    op?: "EQ" | "NEQ"
  ) => void;
  onExcludeFilter?: (cid: string, value: any, displayName: string) => void;
  stateRef?: StateRef<AppState>;
}

interface FieldEntry {
  cid: string;
  displayName: string;
  type: string;
  value: any;
}

const shortenType = (type: string | undefined): string => {
  if (!type) return "str";
  switch (type.toLowerCase()) {
    case "integer":
      return "int";
    case "boolean":
      return "bool";
    case "string":
    case "text":
    case "varchar":
      return "str";
    case "timestamp":
    case "datetime":
    case "date":
      return "time";
    case "double":
    case "float":
    case "real":
    case "numeric":
      return "num";
    default:
      return type.length > 6 ? type.slice(0, 5) : type;
  }
};

const MAX_JSON_UNPACK_CHARS = 262_144;

const EMPTY_FORENSIC_CAPS: ForensicCapabilities = {
  canDecodeUtf16LE: false,
  canDecodeUtf8: false,
  canDecodeUrl: false,
  canDefang: false,
};

const isEmptyFieldValue = (val: any): boolean =>
  val === null || val === undefined || val === "";

const EventDetailSidebarInner: React.FC<EventDetailSidebarProps> = ({
  schema,
  rowData,
  rowIndex,
  globalRowIndex,
  isLoadingFullRow,
  totalSchemaCols,
  fullRowError,
  onClose,
  clipboard,
  onAddFilter,
  onExcludeFilter,
  stateRef,
}) => {
  const [sidebarWidth, setSidebarWidth] = useState<number>(440);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1440
  );
  const [searchTerm, setSearchTerm] = useState<string>("");
  const isWideSchema = Boolean(schema?.columns && schema.columns.length > 100);
  const [hideEmptyFields, setHideEmptyFields] = useState<boolean>(isWideSchema);
  const [copiedAll, setCopiedAll] = useState<boolean>(false);
  const [copiedCid, setCopiedCid] = useState<string | null>(null);
  const [addedFilterState, setAddedFilterState] = useState<{
    cid: string;
    op: "EQ" | "NEQ";
  } | null>(null);
  const [activeDecoded, setActiveDecoded] = useState<{ [cid: string]: DecodeResult }>({});
  const [capsByCid, setCapsByCid] = useState<Record<string, ForensicCapabilities>>({});
  const [copiedDecodedCid, setCopiedDecodedCid] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState<string>("");
  const [activeZone, setActiveZone] = useState<FocusZone>(() => getFocusZone());
  const scanReqIdRef = useRef<number>(0);
  const decodeReqIdRef = useRef<number>(0);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleResize = () => {
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  const maxSidebarWidth =
    viewportWidth >= 700
      ? Math.max(280, Math.min(720, viewportWidth - 420))
      : Math.max(240, Math.floor(viewportWidth * 0.55));
  const minSidebarWidth = Math.min(280, Math.max(220, Math.floor(viewportWidth * 0.35)));
  const effectiveWidth = Math.max(
    minSidebarWidth,
    Math.min(maxSidebarWidth, sidebarWidth)
  );

  useEffect(() => subscribeFocusZone(setActiveZone), []);

  useEffect(() => {
    if (rowData !== null || rowIndex !== null) {
      setFocusZone("detail");
    }
  }, []);

  useEffect(() => {
    setHideEmptyFields(isWideSchema);
  }, [isWideSchema]);

  useEffect(() => {
    scanReqIdRef.current++;
    decodeReqIdRef.current++;
    setCapsByCid({});
    setActiveDecoded({});
  }, [rowData, rowIndex]);

  useEffect(() => {
    const reqId = ++scanReqIdRef.current;
    if (!rowData) {
      setCapsByCid({});
      return;
    }
    const precomputed = (rowData as any)?._forensicCaps;
    if (precomputed && typeof precomputed === "object" && !Array.isArray(precomputed)) {
      setCapsByCid(precomputed as Record<string, ForensicCapabilities>);
      return;
    }
    if (isLoadingFullRow) {
      return;
    }
    if (!hasTauriIpc()) {
      return;
    }
    scanForensicCapabilitiesBatch(rowData as Record<string, unknown>)
      .then((caps) => {
        if (scanReqIdRef.current !== reqId) return;
        setCapsByCid(caps || {});
      })
      .catch(() => {
        if (scanReqIdRef.current !== reqId) return;
        setCapsByCid({});
      });
  }, [rowData, rowIndex, isLoadingFullRow]);

  const handleDecode = useCallback(
    async (cid: string, type: DecodeType, rawText: string) => {
      if (!hasTauriIpc()) return;
      const reqId = decodeReqIdRef.current;
      try {
        const res = await decodeForensicValue(type, rawText);
        if (decodeReqIdRef.current !== reqId || !res) return;
        setActiveDecoded((prev) => ({
          ...prev,
          [cid]: res,
        }));
      } catch {
        // Ignore cancelled or failed forensic decode IPC calls
      }
    },
    []
  );

  const handleCloseDecoded = useCallback((cid: string) => {
    setActiveDecoded((prev) => {
      const next = { ...prev };
      delete next[cid];
      return next;
    });
  }, []);

  const handleCloseWithFocusReturn = useCallback(() => {
    setFocusZone("grid");
    try {
      getGridNavController()?.focusGrid?.();
    } catch {
      // Ignore focus errors in headless tests
    }
    onClose();
  }, [onClose]);

  const handleAddFilter = useCallback(
    (cid: string, value: any, displayName: string) => {
      onAddFilter?.(cid, value, displayName, "EQ");
      setAddedFilterState({ cid, op: "EQ" });
      setLiveStatus(`Added filter ${displayName} equals ${value === null || value === undefined ? "null" : String(value)}`);
      setTimeout(() => {
        setAddedFilterState((prev) =>
          prev && prev.cid === cid && prev.op === "EQ" ? null : prev
        );
      }, 1500);
    },
    [onAddFilter]
  );

  const handleExcludeFilter = useCallback(
    (cid: string, value: any, displayName: string) => {
      if (onExcludeFilter) {
        onExcludeFilter(cid, value, displayName);
      } else if (stateRef) {
        actions.addFilterRuleWithOp(cid, "NEQ", value, stateRef);
      } else {
        onAddFilter?.(cid, value, displayName, "NEQ");
      }
      setAddedFilterState({ cid, op: "NEQ" });
      setLiveStatus(`Added filter ${displayName} not equals ${value === null || value === undefined ? "null" : String(value)}`);
      setTimeout(() => {
        setAddedFilterState((prev) =>
          prev && prev.cid === cid && prev.op === "NEQ" ? null : prev
        );
      }, 1500);
    },
    [onExcludeFilter, onAddFilter, stateRef]
  );

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Close on Escape key and return focus to grid
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        isHintOverlayOpen() ||
        isKeymapOverlayOpen()
      ) {
        return;
      }
      if (e.key === "Escape") {
        if (searchInputRef.current && e.target === searchInputRef.current) {
          if (searchTerm) {
            e.preventDefault();
            setSearchTerm("");
            return;
          }
          e.preventDefault();
          handleCloseWithFocusReturn();
          return;
        }
        if (isEditableTarget(e.target)) {
          return;
        }
        e.preventDefault();
        handleCloseWithFocusReturn();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleCloseWithFocusReturn, searchTerm]);

  // Extract all fields in event row
  const fieldEntries: FieldEntry[] = useMemo(() => {
    if (!rowData || !schema) return [];
    const entries: FieldEntry[] = [];
    const seen = new Set<string>();

    // 1. All schema columns (natural display order)
    if (schema.columns) {
      for (const cid of schema.columns) {
        if (cid.startsWith("_")) continue;
        seen.add(cid);
        const md = schema.columnMetadata ? schema.columnMetadata[cid] : null;
        let rawType: any = md?.columnType;
        if (!rawType && typeof schema.columnType === "function") {
          try {
            rawType = schema.columnType(cid);
          } catch {
            rawType = typeof rowData[cid];
          }
        }
        if (!rawType) {
          rawType = typeof rowData[cid];
        }
        const colType =
          typeof rawType === "string"
            ? rawType
            : rawType?.sqlTypeName || rawType?.kind || "str";
        entries.push({
          cid,
          displayName: md?.displayName || cid,
          type: colType,
          value: rowData[cid],
        });
      }
    }

    // 2. Any other data keys in rowData not in schema.columns (excluding '_' internal props)
    for (const key of Object.keys(rowData)) {
      if (key.startsWith("_") || seen.has(key)) continue;
      entries.push({
        cid: key,
        displayName: key,
        type: typeof rowData[key],
        value: rowData[key],
      });
    }

    // 3. Unpack nested JSON fields if present (e.g. Details, ExtraFieldInfo, EventData)
    // Skip automatic JSON.parse() on huge blobs (> 256 KB) to protect the UI thread.
    const jsonUnpacked: FieldEntry[] = [];
    for (const entry of entries) {
      if (
        typeof entry.value === "string" &&
        entry.value.length <= MAX_JSON_UNPACK_CHARS &&
        entry.value.trim().startsWith("{")
      ) {
        try {
          const parsed = JSON.parse(entry.value.trim());
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            for (const [subKey, subVal] of Object.entries(parsed)) {
              const fullCid = `${entry.cid}.${subKey}`;
              if (!seen.has(fullCid)) {
                seen.add(fullCid);
                jsonUnpacked.push({
                  cid: fullCid,
                  displayName: subKey,
                  type: typeof subVal === "object" ? "json" : typeof subVal,
                  value: subVal,
                });
              }
            }
          }
        } catch {}
      }
    }
    entries.push(...jsonUnpacked);

    return entries;
  }, [schema, rowData]);

  const emptyFieldCount = useMemo(() => {
    let count = 0;
    for (const entry of fieldEntries) {
      if (isEmptyFieldValue(entry.value)) {
        count++;
      }
    }
    return count;
  }, [fieldEntries]);

  // Filter fields based on hideEmptyFields and search term (with slash and backslash normalization)
  const filteredEntries = useMemo(() => {
    const visibleEntries = hideEmptyFields
      ? fieldEntries.filter((entry) => !isEmptyFieldValue(entry.value))
      : fieldEntries;

    const q = searchTerm.trim().toLowerCase();
    if (!q) return visibleEntries;
    const qNorm = q.replace(/[\\\/]+/g, "/");

    return visibleEntries.filter((entry) => {
      const nameLower = entry.displayName.toLowerCase();
      const cidLower = entry.cid.toLowerCase();
      const matchName =
        nameLower.includes(q) ||
        nameLower.replace(/[\\\/]+/g, "/").includes(qNorm) ||
        cidLower.includes(q) ||
        cidLower.replace(/[\\\/]+/g, "/").includes(qNorm);

      let matchVal = false;
      if (entry.value !== null && entry.value !== undefined) {
        const valStr = String(entry.value).toLowerCase();
        matchVal =
          valStr.includes(q) ||
          valStr.replace(/[\\\/]+/g, "/").includes(qNorm);
      }
      return matchName || matchVal;
    });
  }, [fieldEntries, hideEmptyFields, searchTerm]);


  // Copy text helper
  const copyText = useCallback(
    (text: string) => {
      if (clipboard && clipboard.writeText) {
        clipboard.writeText(text);
      } else if (navigator && navigator.clipboard) {
        navigator.clipboard.writeText(text);
      }
    },
    [clipboard]
  );

  // Copy all fields as JSON
  const handleCopyAll = useCallback(() => {
    const obj: Record<string, any> = {};
    for (const entry of fieldEntries) {
      obj[entry.cid] = entry.value;
    }
    const jsonStr = JSON.stringify(obj, null, 2);
    copyText(jsonStr);
    setCopiedAll(true);
    setLiveStatus("Copied event JSON to clipboard");
    setTimeout(() => setCopiedAll(false), 1600);
  }, [fieldEntries, copyText]);

  const handleCopyAllRef = useRef(handleCopyAll);
  handleCopyAllRef.current = handleCopyAll;

  useEffect(() => {
    return registerZoneActions("detail", {
      "/": () => {
        searchInputRef.current?.focus?.();
        searchInputRef.current?.select?.();
        return true;
      },
      y: () => {
        handleCopyAllRef.current();
        return true;
      },
      e: () => {
        setHideEmptyFields((prev) => !prev);
        return true;
      },
    });
  }, []);

  // Copy individual field value
  const handleCopyFieldVal = useCallback(
    (val: any, cid: string) => {
      const text = val === null || val === undefined ? "" : String(val);
      copyText(text);
      setCopiedCid(cid);
      setLiveStatus(`Copied value for ${cid}`);
      setTimeout(() => setCopiedCid(null), 1400);
    },
    [copyText]
  );

  // Copy decoded field value
  const handleCopyDecoded = useCallback(
    (text: string, cid: string) => {
      copyText(text);
      setCopiedDecodedCid(cid);
      setTimeout(() => setCopiedDecodedCid(null), 1400);
    },
    [copyText]
  );

  const renderValue = (val: any) => {
    if (val === null || val === undefined) {
      return <span className="event-val-null">&lt;null&gt;</span>;
    }
    if (typeof val === "boolean") {
      return (
        <span
          className={
            val ? "event-val-bool event-val-bool-true" : "event-val-bool event-val-bool-false"
          }
        >
          {String(val)}
        </span>
      );
    }
    if (typeof val === "number") {
      return (
        <span className="event-val-number">
          {Number.isInteger(val) ? val.toLocaleString() : val}
        </span>
      );
    }
    if (typeof val === "object") {
      try {
        return (
          <pre className="event-val-code">{JSON.stringify(val, null, 2)}</pre>
        );
      } catch {
        return <span className="event-val-string">{String(val)}</span>;
      }
    }
    return <span className="event-val-string">{String(val)}</span>;
  };

  const rowNumber =
    globalRowIndex !== undefined && globalRowIndex !== null
      ? globalRowIndex.toLocaleString()
      : rowIndex !== null
      ? (rowIndex + 1).toLocaleString()
      : null;

  const splitterPresets = useMemo(
    () => [
      { label: "Compact", value: minSidebarWidth },
      { label: "Default", value: Math.min(maxSidebarWidth, Math.max(minSidebarWidth, 440)) },
      { label: "Wide", value: Math.min(maxSidebarWidth, Math.max(minSidebarWidth, 620)) },
    ],
    [minSidebarWidth, maxSidebarWidth]
  );

  return (
    <div
      id="pulex-event-detail-sidebar"
      className={`event-detail-sidebar${activeZone === "detail" ? " is-zone-focused" : ""}`}
      style={{ width: `${effectiveWidth}px`, maxWidth: "100%" }}
      data-testid="event-detail-sidebar"
      data-pulex-zone="detail"
      onMouseDown={() => setFocusZone("detail")}
    >
      <PanelSplitter
        orientation="vertical"
        value={effectiveWidth}
        min={minSidebarWidth}
        max={maxSidebarWidth}
        defaultValue={Math.min(maxSidebarWidth, Math.max(minSidebarWidth, 440))}
        collapsedValue={minSidebarWidth}
        step={24}
        shiftStep={48}
        inverted={true}
        showPresets={true}
        presets={splitterPresets}
        ariaLabel="Resize event details panel"
        controlsId="pulex-event-detail-sidebar"
        className="event-detail-resizer"
        onChange={setSidebarWidth}
      />
      <span role="status" aria-live="polite" className="sr-only">
        {liveStatus}
      </span>

      {/* Header */}
      <div className="event-detail-header">
        <div className="event-detail-header-left">
          <span
            className="bp4-icon bp4-icon-properties event-detail-title-icon"
            aria-hidden="true"
          />
          <h2 className="event-detail-title" style={{ margin: 0 }}>
            Event details
          </h2>
          {rowNumber !== null && (
            <span className="event-detail-badge" title={`Row index in current view: ${rowNumber}`}>
              Row #{rowNumber}
            </span>
          )}
          {isLoadingFullRow && (
            <Tag
              minimal
              intent={Intent.PRIMARY}
              icon={<Spinner size={10} />}
              style={{ fontSize: 11, padding: "1px 6px", flexShrink: 0 }}
            >
              {totalSchemaCols
                ? `Loading all ${totalSchemaCols.toLocaleString()} fields...`
                : "Loading all fields..."}
            </Tag>
          )}
        </div>
        <div className="event-detail-header-right">
          <button
            type="button"
            className="event-detail-btn-action"
            onClick={handleCopyAll}
            aria-label="Copy event data as JSON"
            title="Copy event data as formatted JSON (y)"
          >
            <span
              aria-hidden="true"
              className={
                copiedAll
                  ? "bp4-icon bp4-icon-tick event-icon-success"
                  : "bp4-icon bp4-icon-duplicate"
              }
            />
            <span className="event-btn-text">
              {copiedAll ? "Copied" : "Copy JSON"}
            </span>
            <KeyBadge keys="y" group="data" zone="detail" />
          </button>
          <button
            type="button"
            className="event-detail-btn-close"
            onClick={handleCloseWithFocusReturn}
            aria-label="Close event details"
            title="Close event details (Esc)"
            data-testid="btn-close-event-detail"
            style={{ width: "auto", minWidth: 26, padding: "0 5px", gap: 4 }}
          >
            <span className="bp4-icon bp4-icon-cross" aria-hidden="true" />
            <KeyBadge keys="Esc" group="data" zone="detail" />
          </button>
        </div>
      </div>

      {/* Full-row hydration error notice */}
      {fullRowError && !isLoadingFullRow && (
        <div
          className="event-detail-error-banner"
          role="alert"
          title={fullRowError}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "4px 10px",
            fontSize: 11,
            backgroundColor: "rgba(219, 55, 55, 0.12)",
            color: "var(--pulex-status-danger-text, #991b1b)",
            borderBottom: "1px solid rgba(219, 55, 55, 0.25)",
          }}
        >
          <span className="bp4-icon bp4-icon-warning-sign" aria-hidden="true" />
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            Partial fields only (full-row fetch failed: {fullRowError})
          </span>
        </div>
      )}

      {/* Search Filter Bar */}
      <section
        className="event-detail-search-bar"
        aria-labelledby="pulex-event-detail-filter-heading"
      >
        <h3 id="pulex-event-detail-filter-heading" className="sr-only">
          Filter fields
        </h3>
        <label htmlFor="pulex-event-detail-search" className="sr-only">
          Filter fields or values
        </label>
        <InputGroup
          id="pulex-event-detail-search"
          className="event-detail-search-input"
          inputRef={searchInputRef}
          leftIcon="search"
          placeholder="Filter fields or values..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          rightElement={
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 2,
                paddingRight: 4,
              }}
            >
              {searchTerm && (
                <Button
                  icon="cross"
                  minimal
                  small
                  aria-label="Clear field filter"
                  onClick={() => setSearchTerm("")}
                  title="Clear search"
                />
              )}
              <KeyBadge keys="/" group="data" zone="detail" />
            </span>
          }
          small
        />
        {emptyFieldCount > 0 && (
          <Button
            small
            minimal
            active={!hideEmptyFields}
            aria-pressed={!hideEmptyFields}
            aria-label={
              hideEmptyFields
                ? `Show ${emptyFieldCount} empty fields`
                : "Hide empty fields"
            }
            onClick={() => setHideEmptyFields((prev) => !prev)}
            title={
              hideEmptyFields
                ? `Show ${emptyFieldCount} empty/null fields (e)`
                : "Hide empty/null fields (e)"
            }
            style={{ fontSize: 11, whiteSpace: "nowrap", flexShrink: 0 }}
          >
            {hideEmptyFields ? `Show empty (${emptyFieldCount})` : "Hide empty"}{" "}
            <KeyBadge keys="e" group="data" zone="detail" />
          </Button>
        )}
        <span className="event-detail-count-badge">
          {filteredEntries.length} / {fieldEntries.length}
        </span>
      </section>

      {/* Table Body */}
      <section
        className="event-detail-body"
        aria-labelledby="pulex-event-detail-fields-heading"
      >
        <h3 id="pulex-event-detail-fields-heading" className="sr-only">
          Event field values
        </h3>
        {filteredEntries.length === 0 ? (
          <div className="event-detail-empty">
            <span
              className="bp4-icon bp4-icon-search event-detail-empty-icon"
              aria-hidden="true"
            />
            <p className="pulex-prose-measure">
              {searchTerm
                ? `No ${hideEmptyFields ? "non-empty " : ""}fields match "${searchTerm}".`
                : hideEmptyFields && emptyFieldCount > 0
                ? `All ${fieldEntries.length} fields are empty or null.`
                : "No fields to display."}
            </p>
            {hideEmptyFields && emptyFieldCount > 0 && (
              <Button
                small
                minimal
                intent={Intent.PRIMARY}
                style={{ marginTop: 8 }}
                onClick={() => setHideEmptyFields(false)}
              >
                Show empty ({emptyFieldCount})
              </Button>
            )}
          </div>
        ) : (
          <table className="event-detail-table">
            <thead>
              <tr>
                <th scope="col" className="th-field-name">Field name</th>
                <th scope="col" className="th-field-val">Field content</th>
              </tr>
            </thead>
            <tbody>
              {filteredEntries.map((entry) => {
                const isCopied = copiedCid === entry.cid;
                const isDecodedCopied = copiedDecodedCid === entry.cid;
                const currentDecoded = activeDecoded[entry.cid];
                const stringVal =
                  entry.value !== null && entry.value !== undefined
                    ? String(entry.value)
                    : "";
                const precomputedCaps = (rowData as any)?._forensicCaps;
                const effectiveCapsMap =
                  precomputedCaps &&
                  typeof precomputedCaps === "object" &&
                  !Array.isArray(precomputedCaps)
                    ? (precomputedCaps as Record<string, ForensicCapabilities>)
                    : capsByCid;
                const caps = effectiveCapsMap[entry.cid] || EMPTY_FORENSIC_CAPS;
                return (
                  <tr key={entry.cid} className="event-detail-row">
                    <td className="event-col-name">
                      <div className="event-name-container">
                        <div className="event-name-line">
                          <span
                            className="event-name-text"
                            title={entry.displayName}
                          >
                            {entry.displayName}
                          </span>
                          <span
                            className="event-type-tag"
                            title={`Data type: ${entry.type}`}
                          >
                            {shortenType(entry.type)}
                          </span>
                        </div>
                        {entry.displayName !== entry.cid && (
                          <div
                            className="event-cid-subtext"
                            title={`Database column: ${entry.cid}`}
                          >
                            {entry.cid}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="event-col-val">
                      <div className="event-val-container">
                        <div className="event-val-content">
                          {renderValue(entry.value)}

                          {/* DFIR Forensic Actions Toolbar */}
                          {(caps.canDecodeUtf16LE ||
                            caps.canDecodeUtf8 ||
                            caps.canDecodeUrl ||
                            caps.canDefang) && (
                            <div className="event-forensic-bar">
                              <span className="event-forensic-label">
                                Forensic:
                              </span>
                              {caps.canDecodeUtf16LE && (
                                <button
                                  type="button"
                                  className={`event-btn-forensic btn-ps-b64${
                                    currentDecoded?.type === "b64_utf16le"
                                      ? " active"
                                      : ""
                                  }`}
                                  onClick={() =>
                                    handleDecode(
                                      entry.cid,
                                      "b64_utf16le",
                                      caps.detectedBase64Token || stringVal
                                    )
                                  }
                                  title="Decode PowerShell UTF-16LE Base64 payload (-enc)"
                                >
                                  PS B64
                                </button>
                              )}
                              {caps.canDecodeUtf8 && (
                                <button
                                  type="button"
                                  className={`event-btn-forensic${
                                    currentDecoded?.type === "b64_utf8"
                                      ? " active"
                                      : ""
                                  }`}
                                  onClick={() =>
                                    handleDecode(
                                      entry.cid,
                                      "b64_utf8",
                                      caps.detectedBase64Token || stringVal
                                    )
                                  }
                                  title="Decode standard Base64 string (UTF-8)"
                                >
                                  B64 UTF-8
                                </button>
                              )}
                              {caps.canDecodeUrl && (
                                <button
                                  type="button"
                                  className={`event-btn-forensic${
                                    currentDecoded?.type === "url"
                                      ? " active"
                                      : ""
                                  }`}
                                  onClick={() =>
                                    handleDecode(entry.cid, "url", stringVal)
                                  }
                                  title="Decode URL percent-encoded characters"
                                >
                                  URL Dec
                                </button>
                              )}
                              {caps.canDefang && (
                                <button
                                  type="button"
                                  className={`event-btn-forensic btn-defang${
                                    currentDecoded?.type === "defang"
                                      ? " active"
                                      : ""
                                  }`}
                                  onClick={() =>
                                    handleDecode(entry.cid, "defang", stringVal)
                                  }
                                  title="Defang IoCs (hxxp, 192[.]168[.]1[.]1) for safe sharing"
                                >
                                  Defang
                                </button>
                              )}
                            </div>
                          )}

                          {/* Decoded/Defanged Output Card */}
                          {currentDecoded && (
                            <div className="event-decoded-card">
                              <div className="event-decoded-card-header">
                                <span className="event-decoded-card-title">
                                  <span className="bp4-icon bp4-icon-code" />{" "}
                                  {currentDecoded.label}
                                </span>
                                <div className="event-decoded-card-actions">
                                  <button
                                    type="button"
                                    className="event-btn-decoded-copy"
                                    onClick={() =>
                                      handleCopyDecoded(
                                        currentDecoded.result,
                                        entry.cid
                                      )
                                    }
                                    title="Copy decoded text"
                                  >
                                    <span
                                      className={
                                        isDecodedCopied
                                          ? "bp4-icon bp4-icon-tick event-icon-success"
                                          : "bp4-icon bp4-icon-clipboard"
                                      }
                                    />
                                    {isDecodedCopied ? "Copied!" : "Copy"}
                                  </button>
                                  <button
                                    type="button"
                                    className="event-btn-decoded-close"
                                    onClick={() =>
                                      handleCloseDecoded(entry.cid)
                                    }
                                    aria-label={`Close decoded preview for ${entry.displayName}`}
                                    title="Close decoded preview"
                                  >
                                    <span className="bp4-icon bp4-icon-cross" aria-hidden="true" />
                                  </button>
                                </div>
                              </div>
                              <pre className="event-decoded-content">
                                {currentDecoded.result}
                              </pre>
                            </div>
                          )}
                        </div>
                        <div className="event-row-actions">
                          <button
                            type="button"
                            className={`event-btn-add-filter${
                              addedFilterState?.cid === entry.cid &&
                              addedFilterState.op === "EQ"
                                ? " added"
                                : ""
                            }`}
                            onClick={() =>
                              handleAddFilter(
                                entry.cid,
                                entry.value,
                                entry.displayName
                              )
                            }
                            aria-label={`Filter ${entry.displayName} equals ${
                              entry.value === null || entry.value === undefined
                                ? "null"
                                : String(entry.value)
                            }`}
                            title={
                              addedFilterState?.cid === entry.cid &&
                              addedFilterState.op === "EQ"
                                ? `Added filter == value: ${entry.displayName} = ${
                                    entry.value === null
                                      ? "NULL"
                                      : String(entry.value)
                                  }`
                                : `Filter == value: ${entry.displayName} = ${
                                    entry.value === null
                                      ? "NULL"
                                      : String(entry.value)
                                  }`
                            }
                          >
                            <span
                              aria-hidden="true"
                              className={
                                addedFilterState?.cid === entry.cid &&
                                addedFilterState.op === "EQ"
                                  ? "bp4-icon bp4-icon-tick event-icon-success"
                                  : "bp4-icon bp4-icon-plus"
                              }
                            />
                          </button>
                          <button
                            type="button"
                            className={`event-btn-add-filter event-btn-exclude-filter${
                              addedFilterState?.cid === entry.cid &&
                              addedFilterState.op === "NEQ"
                                ? " added"
                                : ""
                            }`}
                            onClick={() =>
                              handleExcludeFilter(
                                entry.cid,
                                entry.value,
                                entry.displayName
                              )
                            }
                            aria-label={`Filter ${entry.displayName} not equals ${
                              entry.value === null || entry.value === undefined
                                ? "null"
                                : String(entry.value)
                            }`}
                            title={
                              addedFilterState?.cid === entry.cid &&
                              addedFilterState.op === "NEQ"
                                ? `Added filter != value: ${entry.displayName} != ${
                                    entry.value === null
                                      ? "NULL"
                                      : String(entry.value)
                                  }`
                                : `Filter != value: ${entry.displayName} != ${
                                    entry.value === null
                                      ? "NULL"
                                      : String(entry.value)
                                  }`
                            }
                          >
                            <span
                              aria-hidden="true"
                              className={
                                addedFilterState?.cid === entry.cid &&
                                addedFilterState.op === "NEQ"
                                  ? "bp4-icon bp4-icon-tick event-icon-success"
                                  : "bp4-icon bp4-icon-minus"
                              }
                            />
                          </button>
                          <button
                            type="button"
                            className="event-btn-copy-val"
                            onClick={() =>
                              handleCopyFieldVal(entry.value, entry.cid)
                            }
                            aria-label={`Copy value for ${entry.displayName}`}
                            title={`Copy value (${entry.displayName})`}
                          >
                            <span
                              aria-hidden="true"
                              className={
                                isCopied
                                  ? "bp4-icon bp4-icon-tick event-icon-success"
                                  : "bp4-icon bp4-icon-clipboard"
                              }
                            />
                          </button>
                        </div>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {/* Footer info */}
      <div className="event-detail-footer">
        <span className="event-footer-hint">
          {fieldEntries.length} total fields &bull; Press <strong>Esc</strong> to close
        </span>
      </div>
    </div>
  );
};

class EventDetailErrorBoundary extends React.Component<
  { onClose: () => void; children: React.ReactNode },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: { onClose: () => void; children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: any) {
    console.error("EventDetailSidebar render error:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="event-detail-sidebar" style={{ width: 340, padding: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h2 style={{ margin: 0, fontSize: 13, fontWeight: 600, color: "var(--pulex-status-danger-text, #991b1b)" }}>
              Detail view error
            </h2>
            <button
              type="button"
              className="bp4-button bp4-minimal bp4-icon-cross"
              onClick={() => {
                setFocusZone("grid");
                this.props.onClose();
              }}
              aria-label="Close event details"
              title="Close sidebar"
            />
          </div>
          <p style={{ marginTop: 10, fontSize: "12px", color: "#5c7080" }}>
            {this.state.error?.message || "Failed to render event details."}
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}

export const EventDetailSidebar: React.FC<EventDetailSidebarProps> = (props) => {
  return (
    <EventDetailErrorBoundary onClose={props.onClose}>
      <EventDetailSidebarInner {...props} />
    </EventDetailErrorBoundary>
  );
};


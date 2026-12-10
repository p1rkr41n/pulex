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
  isEditableTarget,
  isHintOverlayOpen,
  isKeymapOverlayOpen,
  registerZoneActions,
  setFocusZone,
  subscribeFocusZone,
} from "../keyboardNav";
import { KeyBadge } from "./KeyBadge";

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
  onAddFilter?: (cid: string, value: any, displayName: string) => void;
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
}) => {
  const [sidebarWidth, setSidebarWidth] = useState<number>(440);
  const [searchTerm, setSearchTerm] = useState<string>("");
  const isWideSchema = Boolean(schema?.columns && schema.columns.length > 100);
  const [hideEmptyFields, setHideEmptyFields] = useState<boolean>(isWideSchema);
  const [copiedAll, setCopiedAll] = useState<boolean>(false);
  const [copiedCid, setCopiedCid] = useState<string | null>(null);
  const [addedFilterCid, setAddedFilterCid] = useState<string | null>(null);
  const [activeDecoded, setActiveDecoded] = useState<{ [cid: string]: DecodeResult }>({});
  const [capsByCid, setCapsByCid] = useState<Record<string, ForensicCapabilities>>({});
  const [copiedDecodedCid, setCopiedDecodedCid] = useState<string | null>(null);
  const [activeZone, setActiveZone] = useState<FocusZone>(() => getFocusZone());
  const scanReqIdRef = useRef<number>(0);
  const decodeReqIdRef = useRef<number>(0);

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

  const handleAddFilter = useCallback(
    (cid: string, value: any, displayName: string) => {
      onAddFilter?.(cid, value, displayName);
      setAddedFilterCid(cid);
      setTimeout(() => {
        setAddedFilterCid((prev) => (prev === cid ? null : prev));
      }, 1500);
    },
    [onAddFilter]
  );

  const isDraggingRef = useRef(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(440);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Close on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        isHintOverlayOpen() ||
        isKeymapOverlayOpen() ||
        isEditableTarget(e.target)
      ) {
        return;
      }
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  // Handle panel resizing from left border
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    isDraggingRef.current = true;
    startXRef.current = e.clientX;
    startWidthRef.current = sidebarWidth;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!isDraggingRef.current) return;
      const delta = startXRef.current - moveEvent.clientX;
      const newWidth = Math.max(
        320,
        Math.min(window.innerWidth * 0.75, startWidthRef.current + delta)
      );
      setSidebarWidth(newWidth);
    };

    const handleMouseUp = () => {
      isDraggingRef.current = false;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
      window.removeEventListener("blur", handleMouseUp);
      document.removeEventListener("mouseleave", handleMouseUp);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    window.addEventListener("blur", handleMouseUp);
    document.addEventListener("mouseleave", handleMouseUp);
  }, [sidebarWidth]);

  // Safety cleanup on unmount if user presses Esc while dragging
  useEffect(() => {
    return () => {
      if (isDraggingRef.current) {
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      }
    };
  }, []);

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

  return (
    <div
      className={`event-detail-sidebar${activeZone === "detail" ? " is-zone-focused" : ""}`}
      style={{ width: `${sidebarWidth}px` }}
      data-testid="event-detail-sidebar"
      data-pulex-zone="detail"
      onMouseDown={() => setFocusZone("detail")}
    >
      <div
        className="event-detail-resizer"
        onMouseDown={handleMouseDown}
        onDoubleClick={() => setSidebarWidth(440)}
        title="Drag horizontally to resize (Double-click to reset 440px)"
      />

      {/* Header */}
      <div className="event-detail-header">
        <div className="event-detail-header-left">
          <span className="bp4-icon bp4-icon-properties event-detail-title-icon" />
          <span className="event-detail-title">Event Details</span>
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
              style={{ fontSize: 10, padding: "1px 6px", flexShrink: 0 }}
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
            title="Copy event data as formatted JSON (y)"
          >
            <span
              className={
                copiedAll
                  ? "bp4-icon bp4-icon-tick event-icon-success"
                  : "bp4-icon bp4-icon-duplicate"
              }
            />
            <span className="event-btn-text">
              {copiedAll ? "Copied!" : "Copy JSON"}
            </span>
            <KeyBadge keys="y" group="data" zone="detail" />
          </button>
          <button
            type="button"
            className="event-detail-btn-close"
            onClick={onClose}
            title="Close event details (Esc)"
            data-testid="btn-close-event-detail"
            style={{ width: "auto", minWidth: 26, padding: "0 5px", gap: 4 }}
          >
            <span className="bp4-icon bp4-icon-cross" />
            <KeyBadge keys="Esc" group="data" zone="detail" />
          </button>
        </div>
      </div>

      {/* Full-row hydration error notice */}
      {fullRowError && !isLoadingFullRow && (
        <div
          className="event-detail-error-banner"
          title={fullRowError}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "4px 10px",
            fontSize: 11,
            backgroundColor: "rgba(219, 55, 55, 0.12)",
            color: "#c23030",
            borderBottom: "1px solid rgba(219, 55, 55, 0.25)",
          }}
        >
          <span className="bp4-icon bp4-icon-warning-sign" />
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
      <div className="event-detail-search-bar">
        <InputGroup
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
            onClick={() => setHideEmptyFields((prev) => !prev)}
            title={
              hideEmptyFields
                ? `Show ${emptyFieldCount} empty/null fields (e)`
                : "Hide empty/null fields (e)"
            }
            style={{ fontSize: 10, whiteSpace: "nowrap", flexShrink: 0 }}
          >
            {hideEmptyFields ? `Show empty (${emptyFieldCount})` : "Hide empty"}{" "}
            <KeyBadge keys="e" group="data" zone="detail" />
          </Button>
        )}
        <span className="event-detail-count-badge">
          {filteredEntries.length} / {fieldEntries.length}
        </span>
      </div>

      {/* Table Body */}
      <div className="event-detail-body">
        {filteredEntries.length === 0 ? (
          <div className="event-detail-empty">
            <span className="bp4-icon bp4-icon-search event-detail-empty-icon" />
            <p>
              {searchTerm
                ? `No ${hideEmptyFields ? "non-empty " : ""}fields match "${searchTerm}"`
                : hideEmptyFields && emptyFieldCount > 0
                ? `All ${fieldEntries.length} fields are empty/null`
                : "No fields to display"}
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
                <th className="th-field-name">Field Name</th>
                <th className="th-field-val">Field Content</th>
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
                                    title="Close decoded preview"
                                  >
                                    <span className="bp4-icon bp4-icon-cross" />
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
                              addedFilterCid === entry.cid ? " added" : ""
                            }`}
                            onClick={() =>
                              handleAddFilter(
                                entry.cid,
                                entry.value,
                                entry.displayName
                              )
                            }
                            title={
                              addedFilterCid === entry.cid
                                ? `Added to filter: ${entry.displayName} = ${
                                    entry.value === null
                                      ? "NULL"
                                      : String(entry.value)
                                  }`
                                : `Add to filter: ${entry.displayName} = ${
                                    entry.value === null
                                      ? "NULL"
                                      : String(entry.value)
                                  }`
                            }
                          >
                            <span
                              className={
                                addedFilterCid === entry.cid
                                  ? "bp4-icon bp4-icon-tick event-icon-success"
                                  : "bp4-icon bp4-icon-plus"
                              }
                            />
                          </button>
                          <button
                            type="button"
                            className="event-btn-copy-val"
                            onClick={() =>
                              handleCopyFieldVal(entry.value, entry.cid)
                            }
                            title="Copy field value"
                          >
                            <span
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
      </div>

      {/* Footer info */}
      <div className="event-detail-footer">
        <span className="event-footer-hint">
          {fieldEntries.length} total fields &bull; Press <strong>Esc</strong> to collapse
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
            <span style={{ fontWeight: 600, color: "#d9534f" }}>Detail View Error</span>
            <button
              className="bp4-button bp4-minimal bp4-icon-cross"
              onClick={this.props.onClose}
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


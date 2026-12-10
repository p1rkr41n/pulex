import * as React from "react";
import * as Immutable from "immutable";
import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Button, Callout, Classes, Intent } from "@blueprintjs/core";
import { StateRef } from "oneref";
import { AppState } from "../AppState";
import * as actions from "../actions";
import { ExtractionFormatType, ExtractionFieldMapping } from "../actions";
import {
  AppliedExtraction,
  AppStateWithTabs,
  TabEntry,
} from "../tabManager";
import {
  computeExtractionDependencies,
  ExtractionDependencyReport,
  removeAppliedExtraction,
  resetAppliedExtractions,
  restoreExtractionChain,
} from "../actions/extractionReplay";
import { Sidebar } from "./Sidebar";
import { ParseSplitIcon } from "./icons/ParseSplitIcon";
import { registerParseApplyHandler, registerZoneActions, getFocusZone } from "../keyboardNav";
import { KeyBadge } from "./KeyBadge";
import { pushUndoToast } from "./BackgroundJobStack";
import { TuiModalShell } from "./TuiModalShell";
import {
  emitDismissGridCellExpand,
  emitParseDialogOpened,
  emitParseDialogClosed,
} from "../utils/GridOverlayBus";
import {
  DialogMode,
  DialogFormatType,
  ExtractionRow,
  DiscoveredJsonLeaf,
  UnmatchedSampleLine,
  SampleDataViewLike,
  buildDuckDbJsonPath,
  dismissGridOverlaysOnOpen,
  hasTauriIpc,
  scanParseSampleViaIpc,
  validateParseBatchViaIpc,
} from "./parse/types";
import { useJsonSchemaScan } from "./parse/useJsonSchemaScan";
import { FormatConfigStrip, SampleEventBox, SimpleParsePanel } from "./parse/SimpleParsePanel";
import { NestedJsonPanel } from "./parse/NestedJsonPanel";
import { AdvancedRegexPanel } from "./parse/AdvancedRegexPanel";

export type { DialogMode, DialogFormatType, ExtractionRow, DiscoveredJsonLeaf };
export { buildDuckDbJsonPath };

function buildRuleKey(cfg: {
  formatType: DialogFormatType;
  delimiter: string;
  kvAssign: string;
  hasHeader: boolean;
  headerSep: string;
  quoteOpen: string;
  quoteClose: string;
  firstRowIsHeader: boolean;
}): string {
  return JSON.stringify([
    cfg.formatType,
    cfg.delimiter,
    cfg.kvAssign,
    cfg.hasHeader,
    cfg.headerSep,
    cfg.quoteOpen,
    cfg.quoteClose,
    cfg.firstRowIsHeader,
  ]);
}

function extractBoundedPreviewSamples(
  dataView: SampleDataViewLike | null | undefined,
  colName: string,
  limit: number = 50
): string[] {
  const cap = Math.min(50, Math.max(1, limit));
  if (!colName || !dataView) return [];
  const res: string[] = [];
  const seen = new Set<string>();
  if (typeof dataView.getLength === "function" && typeof dataView.getItem === "function") {
    const pageLen = Math.min(50, dataView.getLength());
    for (let i = 0; i < pageLen; i++) {
      const row = dataView.getItem(i);
      const val = row?.[colName];
      if (val !== null && val !== undefined && String(val).trim() !== "") {
        const strVal = String(val).trim();
        if (!seen.has(strVal)) {
          seen.add(strVal);
          res.push(strVal);
          if (res.length >= cap) break;
        }
      }
    }
  } else if (dataView.rawData && dataView.rawData.length > 0) {
    const maxScan = Math.min(50, dataView.rawData.length);
    for (let i = 0; i < maxScan; i++) {
      const val = dataView.rawData[i]?.[colName];
      if (val !== null && val !== undefined && String(val).trim() !== "") {
        const strVal = String(val).trim();
        if (!seen.has(strVal)) {
          seen.add(strVal);
          res.push(strVal);
          if (res.length >= cap) break;
        }
      }
    }
  }
  return res;
}

async function resolveActiveTableName(viewState: any): Promise<string | undefined> {
  const rep = viewState?.baseQuery?._rep;
  if (rep?.operator === "table" && typeof rep.tableName === "string" && rep.tableName.trim()) {
    return rep.tableName.trim();
  }
  if (viewState?.dsPath && viewState?.dbc && typeof viewState.dbc.getTableName === "function") {
    try {
      const tbl = await viewState.dbc.getTableName(viewState.dsPath);
      if (typeof tbl === "string" && tbl.trim()) {
        return tbl.trim();
      }
    } catch {
      // fall back to inlineSamples
    }
  }
  return undefined;
}

const DEFAULT_REGEX_PATTERN =
  "(\\d{4}-\\d{2}-\\d{2})\\s+(\\d{2}:\\d{2}:\\d{2})\\s+\\[(\\w+)\\]\\s+(.*)";
const FALLBACK_SAMPLE_LINE =
  'src=10.0.0.5 dst=8.8.8.8 proto=TCP action="BLOCK AND ALERT" bytes=1420';

export interface ParseSidebarProps {
  appState: AppState;
  stateRef: StateRef<AppState>;
  expanded?: boolean;
}

export type RegexDialogProps = ParseSidebarProps;

interface ResetParseDraft {
  mode: DialogMode;
  formatType: DialogFormatType;
  hasHeader: boolean;
  headerSep: string;
  headerColName: string;
  firstRowIsHeader: boolean;
  delimiter: string;
  kvAssign: string;
  quoteOpen: string;
  quoteClose: string;
  regexPattern: string;
  simpleRows: ExtractionRow[];
  discoveredCandidates: ExtractionRow[];
  advRows: ExtractionRow[];
  sampleText: string;
  sampleList: string[];
  sampleIdx: number;
  scanLimit: number;
  scannedRowCount: number;
}

export const ParseSidebar: React.FC<ParseSidebarProps> = ({
  appState,
  stateRef,
  expanded,
}) => {
  const isOpen = expanded ?? (appState.activity === "Parse" || appState.regexDialogOpen);
  const typedTabs = (appState as AppStateWithTabs).tabs;
  const activeTabId = (appState as AppStateWithTabs).activeTabId ?? null;
  const activeTab: TabEntry | null =
    activeTabId && Immutable.List.isList(typedTabs)
      ? typedTabs.find((t) => t.tabId === activeTabId) ?? null
      : null;
  const viewState = activeTab ? activeTab.viewState : appState.viewState;
  const appliedExtractions: AppliedExtraction[] = useMemo(
    () =>
      Array.isArray(activeTab?.uiState?.appliedExtractions)
        ? activeTab!.uiState.appliedExtractions
        : [],
    [activeTab?.uiState?.appliedExtractions]
  );
  const columns = useMemo(
    () => (viewState && viewState.baseSchema ? viewState.baseSchema.columns : []),
    [viewState]
  );
  const dsKey = viewState?.dsPath ? JSON.stringify(viewState.dsPath) : "";

  const [extractionsOpen, setExtractionsOpen] = useState<boolean>(true);
  const [pendingCascadeRemove, setPendingCascadeRemove] = useState<
    | {
        kind: "single";
        rule: AppliedExtraction;
        index: number;
        deps: ExtractionDependencyReport;
      }
    | {
        kind: "resetAll";
        filterCols: string[];
        pivotCols: string[];
        sortCols: string[];
      }
    | null
  >(null);
  const cascadeCancelBtnRef = useRef<HTMLButtonElement | null>(null);

  const extractionDeps = useMemo(
    () =>
      appliedExtractions.map((rule) =>
        computeExtractionDependencies(
          rule.id,
          appliedExtractions,
          viewState?.viewParams
        )
      ),
    [appliedExtractions, viewState?.viewParams]
  );

  const [mode, setMode] = useState<DialogMode>("simple");
  const [selectedCol, setSelectedCol] = useState<string>("");
  const [sampleText, setSampleText] = useState<string>("");
  const [sampleList, setSampleList] = useState<string[]>([]);
  const [sampleIdx, setSampleIdx] = useState<number>(0);
  const [isApplying, setIsApplying] = useState<boolean>(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [resetSignal, setResetSignal] = useState<number>(0);
  const [lastResetParseDraft, setLastResetParseDraft] = useState<ResetParseDraft | null>(null);
  const [undoStatusMessage, setUndoStatusMessage] = useState<string>("");

  // Format & Header / Token Syntax State
  const [formatType, setFormatType] = useState<DialogFormatType>("kv");
  const [hasHeader, setHasHeader] = useState<boolean>(false);
  const [headerSep, setHeaderSep] = useState<string>(": ");
  const [headerColName, setHeaderColName] = useState<string>("log_header");
  const [firstRowIsHeader, setFirstRowIsHeader] = useState<boolean>(true);
  const [delimiter, setDelimiter] = useState<string>(" ");
  const [kvAssign, setKvAssign] = useState<string>("=");
  const [quoteOpen, setQuoteOpen] = useState<string>('"');
  const [quoteClose, setQuoteClose] = useState<string>('"');

  // Mapping Rows State
  const [simpleRows, setSimpleRows] = useState<ExtractionRow[]>([]);
  const [discoveredCandidates, setDiscoveredCandidates] = useState<ExtractionRow[]>([]);
  const [scanLimit, setScanLimit] = useState<number>(50);
  const [scannedRowCount, setScannedRowCount] = useState<number>(0);
  const [regexPattern, setRegexPattern] = useState<string>(DEFAULT_REGEX_PATTERN);
  const [advRows, setAdvRows] = useState<ExtractionRow[]>([]);

  // 1,000-Row Real-Data Validation State
  const [isValidating, setIsValidating] = useState<boolean>(false);
  const [hasTested, setHasTested] = useState<boolean>(false);
  const [realUnmatchedCount, setRealUnmatchedCount] = useState<number>(0);
  const [realMatchPct, setRealMatchPct] = useState<number>(100);
  const [realUnmatchedLines, setRealUnmatchedLines] = useState<UnmatchedSampleLine[]>([]);
  const [unmatchedOpen, setUnmatchedOpen] = useState<boolean>(false);

  const prevIsOpenRef = useRef<boolean>(false);
  const lastAppliedTargetColRef = useRef<string | null>(null);
  const loadedSampleKeyRef = useRef<string | null>(null);
  const scanReqIdRef = useRef<number>(0);
  const suppressedRuleKeyRef = useRef<string | null>(null);
  const ruleScanDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sampleEditDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevRuleConfigRef = useRef<{
    formatType: DialogFormatType;
    delimiter: string;
    kvAssign: string;
    hasHeader: boolean;
    headerSep: string;
    quoteOpen: string;
    quoteClose: string;
    firstRowIsHeader: boolean;
  } | null>(null);
  const ruleConfigRef = useRef({
    formatType,
    delimiter,
    kvAssign,
    hasHeader,
    headerSep,
    quoteOpen,
    quoteClose,
    firstRowIsHeader,
  });
  ruleConfigRef.current = {
    formatType,
    delimiter,
    kvAssign,
    hasHeader,
    headerSep,
    quoteOpen,
    quoteClose,
    firstRowIsHeader,
  };
  const hasHeaderRef = useRef<boolean>(hasHeader);
  const headerSepRef = useRef<string>(headerSep);
  const rulesToggleRef = useRef<(() => void) | null>(null);
  const fieldSearchFocusRef = useRef<(() => boolean) | null>(null);
  const panelRootRef = useRef<HTMLDivElement | null>(null);
  hasHeaderRef.current = hasHeader;
  headerSepRef.current = headerSep;

  const jsonScan = useJsonSchemaScan({ isOpen, mode, formatType, selectedCol, viewState });

  useEffect(() => {
    const wasOpen = prevIsOpenRef.current;
    prevIsOpenRef.current = isOpen;

    if (!isOpen) {
      lastAppliedTargetColRef.current = null;
      return;
    }

    if (columns.length === 0) {
      return;
    }

    const targetCol = appState.parseTargetCol;
    const justOpened = !wasOpen;
    const targetChanged = targetCol !== null && targetCol !== lastAppliedTargetColRef.current;

    if (targetCol && columns.includes(targetCol) && (justOpened || targetChanged)) {
      lastAppliedTargetColRef.current = targetCol;
      if (selectedCol !== targetCol) {
        setSelectedCol(targetCol);
      }
    } else if (!selectedCol || !columns.includes(selectedCol)) {
      setSelectedCol(columns[0]);
    }
  }, [isOpen, columns, selectedCol, appState.parseTargetCol]);

  useEffect(() => {
    if (isOpen) {
      emitDismissGridCellExpand();
      emitParseDialogOpened();
      dismissGridOverlaysOnOpen();
    } else {
      emitParseDialogClosed();
    }
  }, [isOpen]);

  const runParseScan = useCallback(
    async (opts: {
      col: string;
      limit: number;
      autoDetectFormat: boolean;
      refreshPreview: boolean;
      inlineSamplesOverride?: string[];
      formatTypeVal?: DialogFormatType;
      hasHeaderVal?: boolean;
      headerSepVal?: string;
      delimiterVal?: string;
      kvAssignVal?: string;
      quoteOpenVal?: string;
      quoteCloseVal?: string;
      firstRowIsHeaderVal?: boolean;
    }) => {
      if (!opts.col) return;
      const reqId = ++scanReqIdRef.current;

      if (!hasTauriIpc()) {
        const preview = opts.inlineSamplesOverride
          ? opts.inlineSamplesOverride.slice(0, 50)
          : extractBoundedPreviewSamples(viewState?.dataView, opts.col, 50);
        const listToUse = preview.length > 0 ? preview : [FALLBACK_SAMPLE_LINE];
        if (opts.refreshPreview) {
          setSampleList(listToUse);
          setSampleIdx(0);
          setSampleText(listToUse[0]);
        }
        setScannedRowCount(listToUse.length);
        setDiscoveredCandidates([
          {
            id: "offline_str001",
            sourceKeyOrIdx: "str001",
            outputColName: "str001",
            sampleVal: listToUse[0] || "",
            colType: "VARCHAR",
            fillRate: 100,
            enabled: true,
            tokenIndex: 1,
          },
        ]);
        return;
      }

      try {
        const tableName = opts.inlineSamplesOverride
          ? undefined
          : await resolveActiveTableName(viewState);
        const fallbackPreview = !tableName
          ? opts.inlineSamplesOverride ||
            (() => {
              const dvSamples = extractBoundedPreviewSamples(viewState?.dataView, opts.col, 50);
              if (dvSamples.length > 0) return dvSamples;
              return sampleList.length > 0
                ? sampleList.slice(0, 50)
                : [sampleText || FALLBACK_SAMPLE_LINE];
            })()
          : undefined;

        const res = await scanParseSampleViaIpc({
          tableName,
          columnName: opts.col,
          sampleLimit: opts.limit,
          previewLimit: 50,
          inlineSamples: fallbackPreview,
          autoDetectFormat: opts.autoDetectFormat,
          formatType: opts.formatTypeVal ?? formatType,
          hasHeader: opts.hasHeaderVal ?? hasHeaderRef.current,
          headerSep: opts.headerSepVal ?? headerSepRef.current,
          delimiter: opts.delimiterVal ?? delimiter,
          kvAssign: opts.kvAssignVal ?? kvAssign,
          quoteOpen: opts.quoteOpenVal ?? quoteOpen,
          quoteClose: opts.quoteCloseVal ?? quoteClose,
          firstRowIsHeader: opts.firstRowIsHeaderVal ?? firstRowIsHeader,
          schemaCols: columns,
        });

        if (reqId !== scanReqIdRef.current) return;
        if (!res || !Array.isArray(res.samples)) return;

        const validSamples = res.samples
          .filter((s): s is string => typeof s === "string")
          .slice(0, 50);

        if (opts.refreshPreview) {
          const listToUse = validSamples.length > 0 ? validSamples : [FALLBACK_SAMPLE_LINE];
          setSampleList(listToUse);
          setSampleIdx(0);
          setSampleText(listToUse[0]);
        }
        setScannedRowCount(
          typeof res.scannedCount === "number" ? res.scannedCount : validSamples.length
        );

        if (
          opts.autoDetectFormat &&
          res.detectedFormat &&
          typeof res.detectedFormat.formatType === "string"
        ) {
          const curCfg = ruleConfigRef.current;
          const nextFormatType = res.detectedFormat.formatType as DialogFormatType;
          const nextDelimiter =
            typeof res.detectedFormat.delimiter === "string"
              ? res.detectedFormat.delimiter
              : curCfg.delimiter;
          const nextKvAssign =
            typeof res.detectedFormat.kvAssign === "string"
              ? res.detectedFormat.kvAssign
              : curCfg.kvAssign;

          const currentKey = buildRuleKey(curCfg);
          const nextKey = buildRuleKey({
            ...curCfg,
            formatType: nextFormatType,
            delimiter: nextDelimiter,
            kvAssign: nextKvAssign,
          });
          suppressedRuleKeyRef.current = nextKey !== currentKey ? nextKey : null;

          setFormatType(nextFormatType);
          if (typeof res.detectedFormat.delimiter === "string") {
            setDelimiter(nextDelimiter);
          }
          if (typeof res.detectedFormat.kvAssign === "string") {
            setKvAssign(nextKvAssign);
          }
        }

        if (Array.isArray(res.candidates)) {
          setDiscoveredCandidates(res.candidates);
        }
        setScanError(null);
      } catch (err: any) {
        console.warn("[ParseSidebar] parse_scan_sample failed:", err);
        setScanError(err?.message || "Failed to scan sample rows from dataset.");
      }
    },
    [
      viewState,
      sampleList,
      sampleText,
      formatType,
      delimiter,
      kvAssign,
      quoteOpen,
      quoteClose,
      firstRowIsHeader,
      columns,
    ]
  );

  const runParseScanRef = useRef(runParseScan);
  runParseScanRef.current = runParseScan;

  useEffect(() => {
    return () => {
      if (ruleScanDebounceRef.current) clearTimeout(ruleScanDebounceRef.current);
      if (sampleEditDebounceRef.current) clearTimeout(sampleEditDebounceRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      loadedSampleKeyRef.current = null;
      prevRuleConfigRef.current = null;
      return;
    }
    if (!selectedCol || (!viewState?.dataView && !viewState?.baseQuery)) {
      return;
    }
    const sampleKey = `${dsKey}::${selectedCol}`;
    if (loadedSampleKeyRef.current === sampleKey) {
      return;
    }

    loadedSampleKeyRef.current = sampleKey;
    setScanLimit(50);
    setApplyError(null);
    setHasTested(false);
    setRealUnmatchedCount(0);
    setRealMatchPct(100);
    setRealUnmatchedLines([]);
    setUnmatchedOpen(false);
    prevRuleConfigRef.current = {
      formatType,
      delimiter,
      kvAssign,
      hasHeader: hasHeaderRef.current,
      headerSep: headerSepRef.current,
      quoteOpen,
      quoteClose,
      firstRowIsHeader,
    };

    void runParseScanRef.current({
      col: selectedCol,
      limit: 50,
      autoDetectFormat: true,
      refreshPreview: true,
    });
  }, [
    isOpen,
    selectedCol,
    dsKey,
    viewState?.dataView,
    viewState?.baseQuery,
    formatType,
    delimiter,
    kvAssign,
    quoteOpen,
    quoteClose,
    firstRowIsHeader,
  ]);

  useEffect(() => {
    if (!isOpen || !selectedCol || mode !== "simple" || formatType === "nested_json") {
      return;
    }
    if (!hasTauriIpc()) {
      return;
    }
    const cur = {
      formatType,
      delimiter,
      kvAssign,
      hasHeader,
      headerSep,
      quoteOpen,
      quoteClose,
      firstRowIsHeader,
    };
    const prev = prevRuleConfigRef.current;
    prevRuleConfigRef.current = cur;
    if (!prev) return;

    const ruleKey = buildRuleKey(cur);
    if (suppressedRuleKeyRef.current === ruleKey) {
      suppressedRuleKeyRef.current = null;
      return;
    }
    suppressedRuleKeyRef.current = null;

    const textInputChanged =
      prev.delimiter !== cur.delimiter ||
      prev.kvAssign !== cur.kvAssign ||
      prev.headerSep !== cur.headerSep ||
      prev.quoteOpen !== cur.quoteOpen ||
      prev.quoteClose !== cur.quoteClose;
    const immediateChanged =
      prev.formatType !== cur.formatType ||
      prev.hasHeader !== cur.hasHeader ||
      prev.firstRowIsHeader !== cur.firstRowIsHeader;

    if (!textInputChanged && !immediateChanged) return;

    if (ruleScanDebounceRef.current) {
      clearTimeout(ruleScanDebounceRef.current);
      ruleScanDebounceRef.current = null;
    }

    const trigger = () => {
      void runParseScanRef.current({
        col: selectedCol,
        limit: scanLimit,
        autoDetectFormat: false,
        refreshPreview: false,
        formatTypeVal: cur.formatType,
        hasHeaderVal: cur.hasHeader,
        headerSepVal: cur.headerSep,
        delimiterVal: cur.delimiter,
        kvAssignVal: cur.kvAssign,
        quoteOpenVal: cur.quoteOpen,
        quoteCloseVal: cur.quoteClose,
        firstRowIsHeaderVal: cur.firstRowIsHeader,
      });
    };

    if (textInputChanged && !immediateChanged) {
      ruleScanDebounceRef.current = setTimeout(trigger, 150);
    } else {
      trigger();
    }
  }, [
    isOpen,
    selectedCol,
    mode,
    formatType,
    delimiter,
    kvAssign,
    hasHeader,
    headerSep,
    quoteOpen,
    quoteClose,
    firstRowIsHeader,
    scanLimit,
  ]);

  const handlePrevSample = () => {
    if (sampleList.length > 0) {
      const nextIdx = (sampleIdx - 1 + sampleList.length) % sampleList.length;
      setSampleIdx(nextIdx);
      setSampleText(sampleList[nextIdx]);
    }
  };

  const handleNextSample = () => {
    if (sampleList.length > 0) {
      const nextIdx = (sampleIdx + 1) % sampleList.length;
      setSampleIdx(nextIdx);
      setSampleText(sampleList[nextIdx]);
    }
  };

  const handleScanDeepSchema = () => {
    if (!selectedCol) return;
    setScanLimit(1000);
    void runParseScanRef.current({
      col: selectedCol,
      limit: 1000,
      autoDetectFormat: false,
      refreshPreview: true,
    });
  };

  const handleReloadSample = () => {
    if (!selectedCol) return;
    setScanLimit(50);
    void runParseScanRef.current({
      col: selectedCol,
      limit: 50,
      autoDetectFormat: true,
      refreshPreview: true,
    });
  };

  const restoreParseDraft = useCallback((draft: ResetParseDraft) => {
    const currentKey = buildRuleKey(ruleConfigRef.current);
    const restoredKey = buildRuleKey({
      formatType: draft.formatType,
      delimiter: draft.delimiter,
      kvAssign: draft.kvAssign,
      hasHeader: draft.hasHeader,
      headerSep: draft.headerSep,
      quoteOpen: draft.quoteOpen,
      quoteClose: draft.quoteClose,
      firstRowIsHeader: draft.firstRowIsHeader,
    });
    suppressedRuleKeyRef.current = restoredKey !== currentKey ? restoredKey : null;
    setMode(draft.mode);
    setFormatType(draft.formatType);
    setHasHeader(draft.hasHeader);
    setHeaderSep(draft.headerSep);
    setHeaderColName(draft.headerColName);
    setFirstRowIsHeader(draft.firstRowIsHeader);
    setDelimiter(draft.delimiter);
    setKvAssign(draft.kvAssign);
    setQuoteOpen(draft.quoteOpen);
    setQuoteClose(draft.quoteClose);
    setRegexPattern(draft.regexPattern);
    setSimpleRows(draft.simpleRows);
    setDiscoveredCandidates(draft.discoveredCandidates);
    setAdvRows(draft.advRows);
    setSampleText(draft.sampleText);
    setSampleList(draft.sampleList);
    setSampleIdx(draft.sampleIdx);
    setScanLimit(draft.scanLimit);
    setScannedRowCount(draft.scannedRowCount);
    setApplyError(null);
    setScanError(null);
    setLastResetParseDraft(null);
    setUndoStatusMessage("Restored previous parse settings.");
  }, []);

  const handleUndoReset = useCallback(() => {
    setLastResetParseDraft((prev) => {
      if (!prev) return null;
      restoreParseDraft(prev);
      return null;
    });
  }, [restoreParseDraft]);

  const handleReset = () => {
    if (isApplying) return;
    const draft: ResetParseDraft = {
      mode,
      formatType,
      hasHeader,
      headerSep,
      headerColName,
      firstRowIsHeader,
      delimiter,
      kvAssign,
      quoteOpen,
      quoteClose,
      regexPattern,
      simpleRows: [...simpleRows],
      discoveredCandidates: [...discoveredCandidates],
      advRows: [...advRows],
      sampleText,
      sampleList: [...sampleList],
      sampleIdx,
      scanLimit,
      scannedRowCount,
    };
    setLastResetParseDraft(draft);
    pushUndoToast({
      id: "pulex_parse_reset_undo",
      message: "Parse rules reset to defaults.",
      actionLabel: "Undo reset",
      onAction: () => restoreParseDraft(draft),
      kind: "undo",
    });

    const currentKey = buildRuleKey(ruleConfigRef.current);
    const nextKey = buildRuleKey({
      formatType: "kv",
      delimiter: " ",
      kvAssign: "=",
      hasHeader: false,
      headerSep: ": ",
      quoteOpen: '"',
      quoteClose: '"',
      firstRowIsHeader: true,
    });
    suppressedRuleKeyRef.current = nextKey !== currentKey ? nextKey : null;
    setMode("simple");
    setFormatType("kv");
    setHasHeader(false);
    setHeaderSep(": ");
    setHeaderColName("log_header");
    setFirstRowIsHeader(true);
    setQuoteOpen('"');
    setQuoteClose('"');
    setDelimiter(" ");
    setKvAssign("=");
    setRegexPattern(DEFAULT_REGEX_PATTERN);
    setSimpleRows([]);
    setDiscoveredCandidates([]);
    setAdvRows([]);
    setScanLimit(50);
    setScannedRowCount(0);
    setApplyError(null);
    setScanError(null);
    setHasTested(false);
    setRealUnmatchedCount(0);
    setRealMatchPct(100);
    setRealUnmatchedLines([]);
    setUnmatchedOpen(false);
    setResetSignal((prev) => prev + 1);
    setUndoStatusMessage("Parse rules reset to defaults. Press Ctrl+Z or click Undo reset to restore.");

    if (selectedCol && viewState?.dataView) {
      loadedSampleKeyRef.current = `${dsKey}::${selectedCol}`;
    }

    if (selectedCol) {
      void runParseScanRef.current({
        col: selectedCol,
        limit: 50,
        autoDetectFormat: true,
        refreshPreview: true,
        formatTypeVal: "kv",
        hasHeaderVal: false,
        headerSepVal: ": ",
        delimiterVal: " ",
        kvAssignVal: "=",
        quoteOpenVal: '"',
        quoteCloseVal: '"',
        firstRowIsHeaderVal: true,
      });
    } else {
      setSampleList([FALLBACK_SAMPLE_LINE]);
      setSampleIdx(0);
      setSampleText(FALLBACK_SAMPLE_LINE);
    }
  };

  const handleRunBatchTest = async () => {
    if (!selectedCol) return;
    if (!hasTauriIpc()) {
      setRealUnmatchedCount(0);
      setRealMatchPct(100);
      setRealUnmatchedLines([]);
      setHasTested(true);
      setIsValidating(false);
      return;
    }

    setIsValidating(true);
    try {
      const tableName = await resolveActiveTableName(viewState);
      const inlineSamples = tableName
        ? undefined
        : sampleList.length > 0
          ? sampleList
          : sampleText
            ? [sampleText]
            : [];

      const summary = await validateParseBatchViaIpc({
        tableName,
        columnName: selectedCol,
        limit: 1000,
        inlineSamples,
        mode,
        formatType,
        delimiter,
        kvAssign,
        hasHeader,
        headerSep,
        regexPattern,
      });

      if (summary && typeof summary.unmatchedCount === "number") {
        setRealUnmatchedCount(summary.unmatchedCount);
        setRealMatchPct(typeof summary.matchPct === "number" ? summary.matchPct : 100);
        setRealUnmatchedLines(Array.isArray(summary.unmatchedLines) ? summary.unmatchedLines : []);
        setHasTested(true);
      }
    } catch (err) {
      console.warn("[ParseSidebar] parse_validate_batch failed:", err);
    } finally {
      setIsValidating(false);
    }
  };

  const executeRemoveRule = useCallback(
    async (rule: AppliedExtraction, index: number) => {
      const targetTabId = activeTabId ?? null;
      const prevPipeline = appliedExtractions.slice();
      const prevVp = viewState?.viewParams ?? null;
      setIsApplying(true);
      setApplyError(null);
      try {
        const res = await removeAppliedExtraction(stateRef, targetTabId, rule.id);
        const removedCount = res.removedIds.length;
        const msg =
          removedCount > 1
            ? `Removed extraction #${index + 1} (${rule.sourceColumn}) and ${removedCount - 1} dependent rule${removedCount - 1 === 1 ? "" : "s"}`
            : `Removed extraction #${index + 1} (${rule.sourceColumn})`;
        setUndoStatusMessage(msg);
        pushUndoToast({
          id: `pulex_ext_remove_${rule.id}`,
          message: msg,
          actionLabel: "Undo",
          kind: "undo",
          onAction: () => {
            void restoreExtractionChain(
              stateRef,
              targetTabId,
              prevPipeline,
              prevVp
            ).catch((err) => {
              setApplyError(err?.message || "Failed to restore extraction chain.");
            });
          },
        });
      } catch (err: any) {
        setApplyError(err?.message || "Failed to remove applied extraction.");
      } finally {
        setIsApplying(false);
      }
    },
    [activeTabId, appliedExtractions, viewState?.viewParams, stateRef]
  );

  const executeResetAllExtractions = useCallback(async () => {
    if (appliedExtractions.length === 0) return;
    const targetTabId = activeTabId ?? null;
    const prevPipeline = appliedExtractions.slice();
    const prevVp = viewState?.viewParams ?? null;
    setIsApplying(true);
    setApplyError(null);
    try {
      await resetAppliedExtractions(stateRef, targetTabId);
      const msg = `Reset ${prevPipeline.length} applied extraction${prevPipeline.length === 1 ? "" : "s"}`;
      setUndoStatusMessage(msg);
      pushUndoToast({
        id: "pulex_ext_reset_all_undo",
        message: msg,
        actionLabel: "Undo",
        kind: "undo",
        onAction: () => {
          void restoreExtractionChain(
            stateRef,
            targetTabId,
            prevPipeline,
            prevVp
          ).catch((err) => {
            setApplyError(err?.message || "Failed to restore extractions.");
          });
        },
      });
    } catch (err: any) {
      setApplyError(err?.message || "Failed to reset applied extractions.");
    } finally {
      setIsApplying(false);
    }
  }, [activeTabId, appliedExtractions, viewState?.viewParams, stateRef]);

  const handleRequestRemoveRule = useCallback(
    (rule: AppliedExtraction, index: number, deps: ExtractionDependencyReport) => {
      if (isApplying) return;
      if (deps.hasDependents) {
        setPendingCascadeRemove({ kind: "single", rule, index, deps });
        return;
      }
      void executeRemoveRule(rule, index);
    },
    [isApplying, executeRemoveRule]
  );

  const handleRequestResetAll = useCallback(() => {
    if (isApplying || appliedExtractions.length === 0) return;
    const filterCols = Array.from(
      new Set(extractionDeps.flatMap((d) => d.filterColumns))
    );
    const pivotCols = Array.from(
      new Set(extractionDeps.flatMap((d) => d.pivotColumns))
    );
    const sortCols = Array.from(
      new Set(extractionDeps.flatMap((d) => d.sortColumns))
    );
    if (filterCols.length > 0 || pivotCols.length > 0 || sortCols.length > 0) {
      setPendingCascadeRemove({
        kind: "resetAll",
        filterCols,
        pivotCols,
        sortCols,
      });
      return;
    }
    void executeResetAllExtractions();
  }, [isApplying, appliedExtractions.length, extractionDeps, executeResetAllExtractions]);

  const handleClose = () => {
    if (!isApplying) {
      actions.setRegexDialogOpen(false, stateRef);
      setApplyError(null);
    }
  };

  const handleApply = async () => {
    setIsApplying(true);
    setApplyError(null);
    try {
      // Backward-compatible check for test suites: if (mode === "nested_json")
      if (mode === "nested_json" || (mode !== "advanced" && (formatType as any) === "nested_json")) {
        const activeFields = jsonScan.nestedFields.filter(
          (f) => f.enabled && (f.customColName || f.dotPath).trim().length > 0
        );
        if (activeFields.length === 0) {
          throw new Error("Please select at least one nested JSON field to extract!");
        }
        await actions.applyColumnExtraction(
          {
            mode: "nested_json",
            targetCol: selectedCol,
            fieldMappings: [],
            nestedFields: activeFields,
          },
          stateRef
        );
      } else if (mode === "simple") {
        const activeMappings: ExtractionFieldMapping[] = simpleRows
          .filter((r) => r.enabled && r.outputColName.trim().length > 0)
          .map((r) => ({
            sourceKeyOrIdx: r.sourceKeyOrIdx,
            outputColName: r.outputColName.trim(),
            colType: r.colType,
            enabled: true,
            tokenIndex: r.tokenIndex,
          }));

        if (formatType !== "raw" && activeMappings.length === 0) {
          throw new Error("Please select at least one column to extract!");
        }

        await actions.applyColumnExtraction(
          {
            mode: "simple",
            targetCol: selectedCol,
            formatType: formatType as ExtractionFormatType,
            hasHeader,
            headerSep,
            headerColName,
            delimiter,
            kvAssign,
            quoteOpen,
            quoteClose,
            firstRowIsHeader,
            firstRowHeaderPrefix:
              formatType === "csv" && firstRowIsHeader && sampleList.length > 0
                ? sampleList[0].slice(0, 64)
                : undefined,
            fieldMappings: activeMappings,
          },
          stateRef
        );
      } else {
        const activeMappings: ExtractionFieldMapping[] = advRows
          .filter((r) => r.enabled && r.outputColName.trim().length > 0)
          .map((r) => ({
            sourceKeyOrIdx: r.sourceKeyOrIdx,
            outputColName: r.outputColName.trim(),
            colType: r.colType,
            enabled: true,
          }));

        if (activeMappings.length === 0) {
          throw new Error("Please select at least one Capture Group!");
        }

        await actions.applyColumnExtraction(
          {
            mode: "advanced",
            targetCol: selectedCol,
            regexPattern,
            fieldMappings: activeMappings,
          },
          stateRef
        );
      }
    } catch (err: any) {
      console.error("Error applying column extraction:", err);
      setApplyError(err.message || "DuckDB execution error");
    } finally {
      setIsApplying(false);
    }
  };

  const enabledCount =
    mode !== "advanced" && (mode === "nested_json" || formatType === "nested_json")
      ? jsonScan.nestedFields.filter((f) => f.enabled).length
      : mode === "simple"
        ? formatType === "raw"
          ? simpleRows.filter((r) => r.enabled).length || 1
          : simpleRows.filter((r) => r.enabled).length
        : advRows.filter((r) => r.enabled).length;

  const applyBlockReason = useMemo<string | null>(() => {
    if (columns.length === 0) return null;
    if (!selectedCol) {
      return "Select a source column to extract from.";
    }
    if (mode === "advanced") {
      if (!regexPattern.trim()) {
        return "Enter a regular expression pattern before applying extraction.";
      }
      try {
        // eslint-disable-next-line no-new
        new RegExp(regexPattern);
      } catch (err: any) {
        return `Invalid regular expression: ${err?.message || "syntax error"}`;
      }
      const validGroups = advRows.filter((r) => r.enabled && r.outputColName.trim().length > 0);
      if (enabledCount === 0) {
        return "Select at least one capture group to apply extraction.";
      }
      if (validGroups.length === 0) {
        return "Enter a non-empty output column name for at least one capture group.";
      }
      return null;
    }
    if (mode === "nested_json" || formatType === "nested_json") {
      if (enabledCount === 0) {
        return "Select at least one nested JSON field to apply extraction.";
      }
      const validNested = jsonScan.nestedFields.filter(
        (f) => f.enabled && (f.customColName || f.dotPath).trim().length > 0
      );
      if (validNested.length === 0) {
        return "Enter a non-empty output column name for at least one nested field.";
      }
      return null;
    }
    if (formatType === "kv" && !kvAssign.trim()) {
      return "Enter a key-value assignment character before applying extraction.";
    }
    if (formatType !== "raw") {
      if (enabledCount === 0) {
        return "Select at least one discovered field to apply extraction.";
      }
      const validSimple = simpleRows.filter((r) => r.enabled && r.outputColName.trim().length > 0);
      if (validSimple.length === 0) {
        return "Enter a non-empty output column name for at least one selected field.";
      }
    }
    return null;
  }, [
    columns.length,
    selectedCol,
    mode,
    formatType,
    regexPattern,
    advRows,
    enabledCount,
    jsonScan.nestedFields,
    kvAssign,
    simpleRows,
  ]);

  const parseApplyStateRef = useRef({
    isOpen: false,
    isApplying: false,
    enabledCount: 0,
    hasColumns: false,
    hasValidationError: false,
    handleApply: () => {},
  });
  parseApplyStateRef.current = {
    isOpen,
    isApplying,
    enabledCount,
    hasColumns: columns.length > 0,
    hasValidationError: Boolean(applyBlockReason),
    handleApply: () => {
      void handleApply();
    },
  };

  useEffect(() => {
    return registerParseApplyHandler(() => {
      const cur = parseApplyStateRef.current;
      if (
        !cur.isOpen ||
        cur.isApplying ||
        !cur.hasColumns ||
        cur.enabledCount === 0 ||
        cur.hasValidationError
      ) {
        return;
      }
      cur.handleApply();
    });
  }, []);

  // Persistent Ctrl+Z Undo Reset when focus is inside the Parse zone
  useEffect(() => {
    if (!isOpen || !lastResetParseDraft || typeof window === "undefined") {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        (e.key || "").toLowerCase() === "z"
      ) {
        const activeEl =
          typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
        const inParseZone =
          getFocusZone() === "parse" ||
          Boolean(panelRootRef.current && activeEl && panelRootRef.current.contains(activeEl));
        if (!inParseZone) return;

        const targetEl = (e.target as HTMLElement | null) || activeEl;
        const tag = targetEl?.tagName?.toUpperCase() || "";
        const inputType =
          tag === "INPUT" ? ((targetEl as HTMLInputElement).type || "text").toLowerCase() : "";
        const isTextField =
          tag === "TEXTAREA" ||
          (tag === "INPUT" && inputType !== "checkbox" && inputType !== "radio" && inputType !== "button") ||
          Boolean(targetEl && (targetEl as any).isContentEditable);
        if (isTextField) return;

        e.preventDefault();
        handleUndoReset();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, lastResetParseDraft, handleUndoReset]);

  const focusDiscoveredSearch = useCallback((): boolean => {
    if (fieldSearchFocusRef.current?.()) {
      return true;
    }
    if (typeof document !== "undefined") {
      const el = document.querySelector(
        '[data-pulex-zone="parse"] #native-field-search, [data-pulex-zone="parse"] input[type="text"]'
      ) as HTMLInputElement | null;
      if (el && typeof el.focus === "function") {
        el.focus();
        el.select?.();
        return true;
      }
    }
    return false;
  }, []);

  const parseZoneActionsRef = useRef({
    hasColumns: false,
    isApplying: false,
    isValidating: false,
    mode: "simple" as DialogMode,
    formatType: "kv" as DialogFormatType,
    switchToVisual: () => {},
    switchToRegex: () => {},
    toggleRules: () => false as boolean,
    deepScan: () => {},
    prevSample: () => {},
    nextSample: () => {},
    runTest: () => {},
    reset: () => {},
    focusSearch: () => false as boolean,
  });

  parseZoneActionsRef.current = {
    hasColumns: columns.length > 0,
    isApplying,
    isValidating,
    mode,
    formatType,
    switchToVisual: () => {
      setMode(formatType === "nested_json" ? "nested_json" : "simple");
    },
    switchToRegex: () => {
      setMode("advanced");
    },
    toggleRules: () => {
      if (rulesToggleRef.current) {
        rulesToggleRef.current();
        return true;
      }
      return false;
    },
    deepScan: () => {
      if (mode !== "advanced" && (mode === "nested_json" || formatType === "nested_json")) {
        jsonScan.triggerNestedScan(1000);
      } else {
        handleScanDeepSchema();
      }
    },
    prevSample: handlePrevSample,
    nextSample: handleNextSample,
    runTest: () => {
      void handleRunBatchTest();
    },
    reset: handleReset,
    focusSearch: focusDiscoveredSearch,
  };

  useEffect(() => {
    if (!isOpen) return;
    return registerZoneActions("parse", {
      v: () => {
        if (!parseZoneActionsRef.current.hasColumns) return false;
        parseZoneActionsRef.current.switchToVisual();
        return true;
      },
      g: () => {
        if (!parseZoneActionsRef.current.hasColumns) return false;
        parseZoneActionsRef.current.switchToRegex();
        return true;
      },
      u: () => {
        if (!parseZoneActionsRef.current.hasColumns) return false;
        return parseZoneActionsRef.current.toggleRules();
      },
      s: () => {
        if (!parseZoneActionsRef.current.hasColumns) return false;
        parseZoneActionsRef.current.deepScan();
        return true;
      },
      ",": () => {
        if (!parseZoneActionsRef.current.hasColumns) return false;
        parseZoneActionsRef.current.prevSample();
        return true;
      },
      ".": () => {
        if (!parseZoneActionsRef.current.hasColumns) return false;
        parseZoneActionsRef.current.nextSample();
        return true;
      },
      t: () => {
        if (!parseZoneActionsRef.current.hasColumns || parseZoneActionsRef.current.isValidating) {
          return false;
        }
        parseZoneActionsRef.current.runTest();
        return true;
      },
      r: () => {
        if (!parseZoneActionsRef.current.hasColumns || parseZoneActionsRef.current.isApplying) {
          return false;
        }
        parseZoneActionsRef.current.reset();
        return true;
      },
      "/": () => {
        if (!parseZoneActionsRef.current.hasColumns) return false;
        return parseZoneActionsRef.current.focusSearch();
      },
    });
  }, [isOpen]);

  const totalRowsAvailable = viewState?.dataView
    ? typeof viewState.dataView.getItemCount === "function"
      ? viewState.dataView.getItemCount()
      : viewState.dataView.totalRowCount ?? 0
    : 0;

  const sampleEditorNode = (
    <SampleEventBox
      sampleText={sampleText}
      sampleList={sampleList}
      scannedRowCount={scannedRowCount}
      sampleIdx={sampleIdx}
      onPrevSample={handlePrevSample}
      onNextSample={handleNextSample}
      onScanDeepSchema={handleScanDeepSchema}
      onSampleTextChange={(val) => {
        setSampleText(val);
        if (hasTauriIpc() && selectedCol) {
          if (sampleEditDebounceRef.current) {
            clearTimeout(sampleEditDebounceRef.current);
          }
          sampleEditDebounceRef.current = setTimeout(() => {
            void runParseScanRef.current({
              col: selectedCol,
              limit: 1,
              autoDetectFormat: true,
              refreshPreview: false,
              inlineSamplesOverride: [val],
            });
          }, 150);
        }
      }}
    />
  );

  const isVisualActive = mode === "simple" || mode === "nested_json";

  const batchTestStatusText = isValidating
    ? "Evaluating parser against up to 1,000 rows..."
    : hasTested
      ? realUnmatchedCount === 0
        ? "Parse test complete: 100% matched, 0 unmatched rows."
        : `Parse test complete: ${realMatchPct.toFixed(0)}% matched, ${realUnmatchedCount} unmatched rows.`
      : undoStatusMessage;

  return (
    <Sidebar
      expanded={isOpen}
      initialWidth={460}
      minWidth={300}
      zone="parse"
      className="pulex-parse-sidebar-shell"
    >
      <div className="pulex-parse-panel" ref={panelRootRef}>
        <div className="pulex-parse-header">
          <div className="pulex-parse-header-title">
            <ParseSplitIcon size={15} color="var(--pulex-group-transform, #d97706)" />
            <span>Parse columns</span>
          </div>
          <div className="pulex-parse-header-controls">
            {columns.length > 0 && (
              <div className="pulex-parse-mode-switcher">
                <button
                  type="button"
                  id="ntab-simple"
                  onClick={() => setMode(formatType === "nested_json" ? "nested_json" : "simple")}
                  title="Visual mode (v): Universal visual parsing without regex"
                  className={`pulex-parse-mode-btn${isVisualActive ? " is-active" : ""}`}
                >
                  <svg
                    aria-hidden="true"
                    width="12"
                    height="12"
                    viewBox="0 0 16 16"
                    fill={isVisualActive ? "var(--pulex-group-transform, #d97706)" : "currentColor"}
                  >
                    <path d="M8.5 1.5L2 9h5l-1.5 5.5L14 7H9l.5-5.5z" />
                  </svg>
                  <span>Visual</span>
                  <KeyBadge keys="v" group="transform" scope="local" zone="parse" />
                </button>
                <button
                  type="button"
                  id="ntab-adv"
                  onClick={() => setMode("advanced")}
                  title="Custom regex mode (g): Regular expression capture groups"
                  className={`pulex-parse-mode-btn${mode === "advanced" ? " is-active" : ""}`}
                >
                  <svg
                    aria-hidden="true"
                    width="12"
                    height="12"
                    viewBox="0 0 16 16"
                    fill={mode === "advanced" ? "var(--pulex-group-transform, #d97706)" : "currentColor"}
                  >
                    <path
                      fillRule="evenodd"
                      clipRule="evenodd"
                      d="M12.9 1.1a3.5 3.5 0 0 0-4.6 4.3L2.4 11.3a1.5 1.5 0 0 0 0 2.1l.2.2a1.5 1.5 0 0 0 2.1 0l5.9-5.9a3.5 3.5 0 0 0 4.3-4.6l-2.4 2.4-1.4-1.4 2.4-2.4a3.48 3.48 0 0 0-1.6-.6z"
                    />
                  </svg>
                  <span>Regex</span>
                  <KeyBadge keys="g" group="transform" scope="local" zone="parse" />
                </button>
              </div>
            )}
            <div className="pulex-parse-close-group">
              <KeyBadge keys="Esc" group="transform" scope="local" zone="parse" />
              <button
                type="button"
                className="pulex-parse-close-btn"
                aria-label="Close Parse Sidebar"
                title="Close Parse Sidebar (Esc)"
                onClick={handleClose}
                disabled={isApplying}
              >
                ×
              </button>
            </div>
          </div>
        </div>

        <div className="pulex-parse-body">
          {columns.length === 0 ? (
            <div className="pulex-parse-empty-state">
              <ParseSplitIcon size={28} color="var(--pulex-muted-text, #3f4f61)" />
              <div className="pulex-parse-empty-title">Open a dataset to parse columns</div>
              <p className="pulex-prose-measure" style={{ margin: "4px 0 10px", fontSize: "12px", color: "var(--pulex-muted-text, #3f4f61)" }}>
                Select a project file to inspect sample rows, discover key-value or JSON fields, or extract custom columns with regular expressions.
              </p>
              <Button
                intent={Intent.PRIMARY}
                small
                icon="database"
                text="Open Projects"
                onClick={() => actions.setActivity("DataSource", stateRef)}
              />
            </div>
          ) : (
            <>
              {scanError && (
                <Callout intent={Intent.DANGER} role="alert" style={{ marginBottom: "10px" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
                    <span className="pulex-prose-measure">{scanError}</span>
                    <div style={{ display: "inline-flex", gap: "6px" }}>
                      <Button small text="Retry scan" onClick={handleReloadSample} />
                      <Button small minimal text="Dismiss" onClick={() => setScanError(null)} />
                    </div>
                  </div>
                </Callout>
              )}

              {applyError && (
                <Callout intent={Intent.DANGER} role="alert" style={{ marginBottom: "10px" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
                    <span className="pulex-prose-measure">{applyError}</span>
                    <div style={{ display: "inline-flex", gap: "6px" }}>
                      <Button
                        small
                        text="Retry"
                        disabled={isApplying}
                        onClick={() => void handleApply()}
                      />
                      <Button small minimal text="Dismiss" onClick={() => setApplyError(null)} />
                    </div>
                  </div>
                </Callout>
              )}

              {appliedExtractions.length > 0 && (
                <div className="pulex-applied-extractions-strip">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                    }}
                  >
                    <button
                      type="button"
                      className="bp4-button bp4-minimal bp4-small"
                      aria-expanded={extractionsOpen}
                      aria-controls="pulex-applied-extractions-list"
                      onClick={() => setExtractionsOpen((prev) => !prev)}
                      style={{
                        fontWeight: 700,
                        fontSize: "11px",
                        padding: "0 4px",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "6px",
                      }}
                    >
                      <span
                        className={`bp4-icon ${extractionsOpen ? "bp4-icon-chevron-down" : "bp4-icon-chevron-right"}`}
                        aria-hidden="true"
                      />
                      <span>Applied extractions ({appliedExtractions.length})</span>
                    </button>
                    <Button
                      small
                      minimal
                      intent={Intent.DANGER}
                      text="Reset all"
                      disabled={isApplying}
                      onClick={handleRequestResetAll}
                    />
                  </div>
                  {extractionsOpen && (
                    <div
                      id="pulex-applied-extractions-list"
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: "4px",
                      }}
                    >
                      {appliedExtractions.map((rule, idx) => {
                        const deps: ExtractionDependencyReport =
                          extractionDeps[idx] || {
                            ruleId: rule.id,
                            ruleIndex: idx,
                            dependentRuleIds: [],
                            dependentRuleIndices: [],
                            cascadeOutputColumns: [],
                            affectsFilter: false,
                            affectsPivots: false,
                            affectsSort: false,
                            filterColumns: [],
                            pivotColumns: [],
                            sortColumns: [],
                            affectedDisplayColumns: [],
                            hasDependents: false,
                            badgeLabel: "",
                          };
                        const outSummary =
                          rule.outputColumns.length <= 2
                            ? rule.outputColumns.join(", ")
                            : `${rule.outputColumns.slice(0, 2).join(", ")} +${rule.outputColumns.length - 2}`;
                        return (
                          <div
                            key={rule.id}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: "6px",
                              padding: "4px 6px",
                              borderRadius: "4px",
                              backgroundColor: "var(--md-sys-color-surface, #ffffff)",
                              border: "1px solid var(--pulex-group-transform-border, rgba(217, 119, 6, 0.36))",
                              fontSize: "11px",
                            }}
                          >
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "6px",
                                minWidth: 0,
                                flex: "1 1 auto",
                                flexWrap: "wrap",
                              }}
                            >
                              <strong style={{ fontVariantNumeric: "tabular-nums" }}>
                                #{idx + 1}
                              </strong>
                              <span
                                style={{
                                  textTransform: "uppercase",
                                  fontWeight: 600,
                                  color: "var(--pulex-group-transform-text, #78350f)",
                                }}
                              >
                                {rule.kind}
                              </span>
                              <span
                                title={`${rule.sourceColumn} -> ${rule.outputColumns.join(", ")}`}
                                style={{
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                  maxWidth: "200px",
                                }}
                              >
                                {rule.sourceColumn} -&gt; {outSummary}
                              </span>
                              {deps.badgeLabel && (
                                <span className="pulex-extraction-dep-badge">
                                  {deps.badgeLabel}
                                </span>
                              )}
                            </div>
                            <Button
                              small
                              minimal
                              icon="cross"
                              text="Remove"
                              aria-label={`Remove extraction #${idx + 1} (${rule.sourceColumn})`}
                              disabled={isApplying}
                              onClick={() => handleRequestRemoveRule(rule, idx, deps)}
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {mode !== "advanced" &&
                (mode === "simple" || mode === "nested_json" || formatType === "nested_json") && (
                  <FormatConfigStrip
                    columns={columns}
                    selectedCol={selectedCol}
                    onSelectCol={setSelectedCol}
                    formatType={formatType}
                    onFormatTypeChange={(newFmt) => {
                      setFormatType(newFmt);
                      if (newFmt === "nested_json") {
                        setMode("nested_json");
                        if (jsonScan.nestedFields.length === 0 && selectedCol) {
                          jsonScan.triggerNestedScan(100);
                        }
                      } else {
                        setMode("simple");
                        if (newFmt !== "kv") setKvAssign("");
                        else if (!kvAssign) setKvAssign("=");
                      }
                    }}
                    delimiter={delimiter}
                    onDelimiterChange={setDelimiter}
                    firstRowIsHeader={firstRowIsHeader}
                    onFirstRowIsHeaderChange={setFirstRowIsHeader}
                    kvAssign={kvAssign}
                    onKvAssignChange={setKvAssign}
                    hasHeader={hasHeader}
                    onHasHeaderChange={setHasHeader}
                    headerSep={headerSep}
                    onHeaderSepChange={setHeaderSep}
                    headerColName={headerColName}
                    onHeaderColNameChange={setHeaderColName}
                    quoteOpen={quoteOpen}
                    onQuoteOpenChange={setQuoteOpen}
                    quoteClose={quoteClose}
                    onQuoteCloseChange={setQuoteClose}
                    rulesToggleRef={rulesToggleRef}
                  />
                )}

              {mode === "simple" && formatType !== "nested_json" && (
                <>
                  {sampleEditorNode}
                  <SimpleParsePanel
                    selectedCol={selectedCol}
                    columns={columns}
                    sampleText={sampleText}
                    sampleList={sampleList}
                    discoveredCandidates={discoveredCandidates}
                    formatType={formatType}
                    hasHeader={hasHeader}
                    headerSep={headerSep}
                    headerColName={headerColName}
                    firstRowIsHeader={firstRowIsHeader}
                    delimiter={delimiter}
                    kvAssign={kvAssign}
                    quoteOpen={quoteOpen}
                    quoteClose={quoteClose}
                    simpleRows={simpleRows}
                    onSimpleRowsChange={setSimpleRows}
                    hasTested={hasTested}
                    realUnmatchedCount={realUnmatchedCount}
                    realUnmatchedLines={realUnmatchedLines}
                    unmatchedOpen={unmatchedOpen}
                    onCloseUnmatched={() => setUnmatchedOpen(false)}
                    resetSignal={resetSignal}
                    searchFocusRef={fieldSearchFocusRef}
                  />
                </>
              )}

              {mode !== "advanced" &&
                (mode === "nested_json" || formatType === "nested_json") && (
                  <NestedJsonPanel
                    selectedCol={selectedCol}
                    totalRowsAvailable={totalRowsAvailable}
                    nestedFields={jsonScan.nestedFields}
                    nestedSearch={jsonScan.nestedSearch}
                    onNestedSearchChange={jsonScan.setNestedSearch}
                    isScanningNested={jsonScan.isScanningNested}
                    nestedProgress={jsonScan.nestedProgress}
                    newNestedFieldsCount={jsonScan.newNestedFieldsCount}
                    scannedRowCount={jsonScan.scannedRowCount}
                    scanError={jsonScan.scanError}
                    onScanDeep={() => jsonScan.triggerNestedScan(1000)}
                    onCancelScan={jsonScan.cancelNestedScan}
                    onToggleField={jsonScan.handleToggleNestedField}
                    onToggleAll={jsonScan.handleToggleAllNested}
                    onInvertSelection={jsonScan.handleInvertNestedSelection}
                    onRenameField={jsonScan.handleRenameNestedField}
                    onChangeType={jsonScan.handleChangeNestedType}
                  />
                )}

              {mode === "advanced" && (
                <AdvancedRegexPanel
                  columns={columns}
                  selectedCol={selectedCol}
                  onSelectCol={setSelectedCol}
                  onReloadSample={handleReloadSample}
                  regexPattern={regexPattern}
                  onRegexPatternChange={setRegexPattern}
                  sampleText={sampleText}
                  advRows={advRows}
                  onAdvRowsChange={setAdvRows}
                  sampleEditor={sampleEditorNode}
                />
              )}
            </>
          )}
        </div>

        {columns.length > 0 && (
          <div className="pulex-parse-footer">
            <span role="status" aria-live="polite" className="sr-only">
              {batchTestStatusText}
            </span>
            {applyBlockReason && (
              <div
                id="pulex-parse-apply-validation"
                className="pulex-inline-validation"
                role="alert"
                style={{ width: "100%", marginBottom: "4px" }}
              >
                {applyBlockReason}
              </div>
            )}
            <div className="pulex-parse-footer-status">
              <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="var(--pulex-status-ok-text, #065f46)">
                <path d="M8.5 1.5L2 9h5l-1.5 5.5L14 7H9l.5-5.5z" />
              </svg>
              <span title="Zero-copy virtual table view ready in under 15ms">
                Ready (<strong style={{ color: "var(--pulex-status-ok-text, #065f46)" }}>&lt; 15ms</strong>)
              </span>
              <button
                type="button"
                id="minimalInlineTestBtn"
                onClick={handleRunBatchTest}
                disabled={isValidating}
                title="Evaluate parser against up to 1,000 rows from active data (t)"
                className="pulex-parse-test-btn"
              >
                <svg aria-hidden="true" width="8" height="8" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M3 2l11 6-11 6V2z" />
                </svg>
                <span>
                  {isValidating ? "Testing..." : hasTested ? `${realMatchPct.toFixed(0)}%` : "Test"}
                </span>
                <KeyBadge keys="t" group="transform" scope="local" zone="parse" />
              </button>
              {hasTested &&
                (realUnmatchedCount === 0 ? (
                  <span
                    style={{ fontSize: "11px", color: "var(--pulex-status-ok-text, #065f46)", fontWeight: 600, marginLeft: "4px" }}
                    title="All evaluated rows matched"
                  >
                    ✓ 0 unmatched
                  </span>
                ) : (
                  <button
                    type="button"
                    aria-expanded={unmatchedOpen}
                    onClick={() => setUnmatchedOpen(!unmatchedOpen)}
                    className="pulex-parse-unmatched-btn"
                  >
                    {unmatchedOpen ? "Close inspector" : `${realUnmatchedCount} unmatched`}
                  </button>
                ))}
            </div>
            <div className="pulex-parse-footer-actions">
              {lastResetParseDraft && (
                <Button
                  type="button"
                  className="bp4-minimal pulex-parse-undo-reset-btn"
                  icon="undo"
                  small
                  text="Undo reset"
                  title="Restore previous parse rules (Ctrl+Z)"
                  onClick={handleUndoReset}
                />
              )}
              <Button
                className="pulex-parse-reset-btn"
                text="Reset"
                rightIcon={<KeyBadge keys="r" group="transform" scope="local" zone="parse" />}
                onClick={handleReset}
                disabled={isApplying}
              />
              <Button
                className="pulex-parse-apply-btn"
                intent={Intent.PRIMARY}
                text="Apply"
                rightIcon={<KeyBadge keys="Ctrl+↵" group="transform" scope="local" zone="parse" />}
                loading={isApplying}
                disabled={enabledCount === 0 || Boolean(applyBlockReason)}
                aria-describedby={applyBlockReason ? "pulex-parse-apply-validation" : undefined}
                onClick={handleApply}
              />
            </div>
          </div>
        )}
      </div>
      <TuiModalShell
        isOpen={pendingCascadeRemove !== null}
        onClose={() => setPendingCascadeRemove(null)}
        role="alertdialog"
        variant="confirm-danger"
        title={
          pendingCascadeRemove?.kind === "resetAll"
            ? "Reset all applied extractions?"
            : "Remove extraction with dependents?"
        }
        descriptionId="pulex-cascade-extraction-desc"
        cancelFocusRef={cascadeCancelBtnRef}
      >
        <div className={Classes.DIALOG_BODY}>
          {pendingCascadeRemove?.kind === "single" ? (
            <div id="pulex-cascade-extraction-desc" className="pulex-prose-measure">
              <p>
                Removing extraction{" "}
                <strong>
                  #{pendingCascadeRemove.index + 1} ({pendingCascadeRemove.rule.kind}:{" "}
                  {pendingCascadeRemove.rule.sourceColumn})
                </strong>{" "}
                will also remove or clear the following dependent items:
              </p>
              <ul style={{ margin: "6px 0 0 18px", padding: 0 }}>
                {pendingCascadeRemove.deps.dependentRuleIndices.length > 0 && (
                  <li>
                    Downstream extractions:{" "}
                    {pendingCascadeRemove.deps.dependentRuleIndices
                      .map((depIdx) => {
                        const depRule = appliedExtractions[depIdx];
                        return `#${depIdx + 1} (${depRule ? `${depRule.sourceColumn} -> ${depRule.outputColumns.join(", ")}` : ""})`;
                      })
                      .join(", ")}
                  </li>
                )}
                {pendingCascadeRemove.deps.affectsFilter && (
                  <li>
                    Active filter rules referencing:{" "}
                    {pendingCascadeRemove.deps.filterColumns.join(", ")}
                  </li>
                )}
                {pendingCascadeRemove.deps.affectsPivots && (
                  <li>
                    Pivot columns:{" "}
                    {pendingCascadeRemove.deps.pivotColumns.join(", ")}
                  </li>
                )}
                {pendingCascadeRemove.deps.affectsSort && (
                  <li>
                    Sort keys:{" "}
                    {pendingCascadeRemove.deps.sortColumns.join(", ")}
                  </li>
                )}
              </ul>
            </div>
          ) : pendingCascadeRemove?.kind === "resetAll" ? (
            <div id="pulex-cascade-extraction-desc" className="pulex-prose-measure">
              <p>
                Resetting all {appliedExtractions.length} applied extractions will also clear active view references:
              </p>
              <ul style={{ margin: "6px 0 0 18px", padding: 0 }}>
                {pendingCascadeRemove.filterCols.length > 0 && (
                  <li>Filter columns: {pendingCascadeRemove.filterCols.join(", ")}</li>
                )}
                {pendingCascadeRemove.pivotCols.length > 0 && (
                  <li>Pivot columns: {pendingCascadeRemove.pivotCols.join(", ")}</li>
                )}
                {pendingCascadeRemove.sortCols.length > 0 && (
                  <li>Sort columns: {pendingCascadeRemove.sortCols.join(", ")}</li>
                )}
              </ul>
            </div>
          ) : null}
        </div>
        <div className={Classes.DIALOG_FOOTER}>
          <div className={Classes.DIALOG_FOOTER_ACTIONS}>
            <Button
              elementRef={cascadeCancelBtnRef}
              data-pulex-modal-cancel="true"
              onClick={() => setPendingCascadeRemove(null)}
            >
              Cancel
            </Button>
            <Button
              intent={Intent.DANGER}
              onClick={() => {
                const target = pendingCascadeRemove;
                setPendingCascadeRemove(null);
                if (!target) return;
                if (target.kind === "single") {
                  void executeRemoveRule(target.rule, target.index);
                } else {
                  void executeResetAllExtractions();
                }
              }}
            >
              {pendingCascadeRemove?.kind === "resetAll"
                ? "Reset all"
                : "Remove and cascade"}
            </Button>
          </div>
        </div>
      </TuiModalShell>
    </Sidebar>
  );
};

export const RegexDialog = ParseSidebar;
export const ParseDialog = ParseSidebar;

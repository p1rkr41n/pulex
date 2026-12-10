import * as React from "react";
import * as reltab from "reltab";
import { AppState } from "../AppState";
// import type {Scalar} from '../reltab' // eslint-disable-line
import { Button, NumericInput } from "@blueprintjs/core";
import Select, { createFilter, components, MenuListProps } from "react-select";
import AsyncSelect from "react-select/async";
import { StateRef } from "oneref";
import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { ViewState } from "../ViewState";
import { defaultEvalQueryOptions } from "reltab";
import { getOrLoadDistinctValues } from "../distinctCache";
import { parseVirtualJsonCol, formatFilterFieldLabel } from "../utils/filterSummary";
import { checkPresetSchemaCompatibility } from "../utils/filterPresets";
type Option = { value: string; label: string };
type OptionsRet = Option[];
type OptionsLoader = (input: string) => Promise<OptionsRet>;
const { col, constVal } = reltab;

const validRow = (
  columnId: string | null,
  op: reltab.RelOp | null,
  value: reltab.Scalar | Array<Option>,
  schema?: reltab.Schema
): boolean => {
  if (columnId == null || op == null) {
    return false;
  }
  if (schema && schema.columns.includes(columnId)) {
    try {
      const colType = schema.columnType(columnId);
      const isNum =
        reltab.colIsNumeric(colType) ||
        (colType &&
          (colType.kind === "integer" ||
            colType.kind === "real" ||
            (typeof colType.sqlTypeName === "string" &&
              /int|float|double|decimal|numeric/i.test(colType.sqlTypeName))));
      if (isNum) {
        if (reltab.opIsTextOnly(op)) return false;
        if (typeof value === "string" && value.trim() !== "") {
          const num = Number(value.trim());
          if (isNaN(num)) return false;
        }
      }
    } catch {
      // ignore
    }
  }
  if (reltab.opIsUnary(op)) {
    return true;
  }
  if (value == null) {
    return false;
  }
  if (typeof value === "bigint") {
    return true;
  }
  if (typeof value === "number" && isNaN(value)) {
    return false;
  }
  if (typeof value === "string" && value.trim() === "") {
    return false;
  }
  if (Array.isArray(value) && value.length === 0) {
    return false;
  }
  if ((op === "IN" || op === "NOTIN") && (!Array.isArray(value) || value.length === 0)) {
    return false;
  }
  return true;
};

const mkColValsLoader = (
  viewState: ViewState,
  columnId: string
): OptionsLoader => {
  return async (input: string): Promise<OptionsRet> => {
    let vals: string[] = [];
    if (viewState.dbc && viewState.dsPath) {
      try {
        const baseRep = (viewState.baseQuery as any)?._rep;
        const fallbackTbl =
          baseRep?.operator === "table" && typeof baseRep.tableName === "string"
            ? baseRep.tableName
            : typeof (viewState.baseQuery as any)?.tableName === "string"
              ? (viewState.baseQuery as any).tableName
              : "";
        const tblName =
          typeof viewState.dbc.getTableName === "function"
            ? await viewState.dbc.getTableName(viewState.dsPath)
            : fallbackTbl;
        if (tblName) {
          vals = await getOrLoadDistinctValues(viewState.dbc, tblName, columnId);
        }
      } catch { }
    }
    if (input && input.length > 0) {
      const lower = input.toLowerCase();
      vals = vals.filter((v) => v.toLowerCase().includes(lower));
    }
    const options: Option[] = vals.slice(0, 100).map((cv) => ({
      value: cv,
      label: cv,
    }));
    return options;
  };
};

const mkRelExp = (
  columnId: string,
  op: reltab.RelOp,
  value: reltab.Scalar | Option[],
  schema?: reltab.Schema
): reltab.RelExp => {
  let ret;
  if (reltab.opIsUnary(op)) {
    ret = new reltab.UnaryRelExp(op as reltab.UnaryRelOp, reltab.col(columnId));
  } else {
    let expValue: any = value;
    if (typeof expValue === "bigint") {
      const num = Number(expValue);
      expValue = Number.isSafeInteger(num) ? num : expValue.toString();
    }
    if (op === "IN" || op === "NOTIN") {
      let opts: any[] = [];
      if (Array.isArray(value)) {
        opts = value;
      } else if (value != null && value !== "") {
        opts = [{ value: value, label: String(value) }];
      }
      expValue = opts.map((opt: any) => {
        const raw =
          opt && typeof opt === "object" && "value" in opt ? opt.value : opt;
        if (schema && schema.columns.includes(columnId)) {
          try {
            const colType = schema.columnType(columnId);
            const isNum =
              reltab.colIsNumeric(colType) ||
              (colType &&
                (colType.kind === "integer" ||
                  colType.kind === "real" ||
                  (typeof colType.sqlTypeName === "string" &&
                    /int|float|double|decimal|numeric/i.test(
                      colType.sqlTypeName
                    ))));
            if (isNum && typeof raw === "string" && raw.trim() !== "") {
              const num = Number(raw);
              return !isNaN(num) ? num : raw;
            }
          } catch {
            // ignore
          }
        }
        return raw;
      });
    } else if (schema && schema.columns.includes(columnId)) {
      try {
        const colType = schema.columnType(columnId);
        const isNum =
          reltab.colIsNumeric(colType) ||
          (colType &&
            (colType.kind === "integer" ||
              colType.kind === "real" ||
              (typeof colType.sqlTypeName === "string" &&
                /int|float|double|decimal|numeric/i.test(
                  colType.sqlTypeName
                ))));
        if (isNum) {
          if (typeof expValue === "bigint") {
            const num = Number(expValue);
            expValue = Number.isSafeInteger(num) ? num : expValue.toString();
          } else if (typeof expValue === "string" && expValue.trim() !== "") {
            const num = Number(expValue);
            if (!isNaN(num)) {
              expValue = num;
            }
          }
        }
      } catch {
        // ignore schema lookup error
      }
    }
    ret = new reltab.BinRelExp(
      op as reltab.BinRelOp,
      reltab.col(columnId),
      reltab.constVal(expValue)
    );
  }
  return ret;
};

export interface FilterEditorRowProps {
  appState: AppState;
  stateRef: StateRef<AppState>;
  schema: reltab.Schema;
  relExp: reltab.RelExp | null;
  onDeleteRow: (opts?: { fromKeyboard?: boolean }) => void;
  onUpdate: (fe: reltab.RelExp | null) => void;
  rowId: string;
  isSelected?: boolean;
  onSelectRow?: () => void;
  onCollapseRow?: () => void;
  onOpenContextMenu?: (x: number, y: number) => void;
  isDragging?: boolean;
  dropPosition?: "above" | "below" | null;
  onStartPointerDrag?: (e: React.MouseEvent, fromHandle: boolean) => void;
  onDragStart?: (e: React.DragEvent) => void;
  onDragEnd?: (e: React.DragEvent) => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDragLeave?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
}

const getBinOpVal = (
  relExp: reltab.BinRelExp | reltab.UnaryRelExp | null
): any => {
  if (
    relExp &&
    relExp.expType === "BinRelExp" &&
    relExp.rhs.expType === "ConstVal"
  ) {
    const v = relExp.rhs.val;
    if (typeof v === "bigint") {
      const num = Number(v);
      return Number.isSafeInteger(num) ? num : v.toString();
    }
    return v;
  }
  return null;
};

const getExpVal = (
  relExp: reltab.BinRelExp | reltab.UnaryRelExp | null
): any => {
  if (relExp === null) return null;
  const op = relExp.op;
  const expVal = getBinOpVal(relExp);
  let value = expVal;
  if ((op === "IN" || op === "NOTIN") && expVal != null) {
    const arr = Array.isArray(expVal) ? expVal : [expVal];
    value = arr.map((cv: any) => ({ value: cv, label: String(cv) }));
  }
  return value;
};

export interface MultiTagPillInputProps {
  value: Option[] | null;
  placeholder?: string;
  disabled?: boolean;
  distinctSuggestions?: string[];
  inputRef?: React.Ref<HTMLInputElement>;
  onBackspaceEmpty?: () => void;
  onFocus?: () => void;
  onOpen?: () => void;
  onChange: (nextValue: Option[]) => void;
}

export const MultiTagPillInput: React.FC<MultiTagPillInputProps> = ({
  value,
  placeholder = "+ Type or paste list...",
  disabled = false,
  distinctSuggestions = [],
  inputRef: externalInputRef,
  onBackspaceEmpty,
  onFocus,
  onOpen,
  onChange,
}) => {
  const [inputText, setInputText] = useState("");
  const [showMenu, setShowMenu] = useState(false);
  const localInputRef = useRef<HTMLInputElement | null>(null);
  const setMergedInputRef = useCallback(
    (el: HTMLInputElement | null) => {
      localInputRef.current = el;
      if (typeof externalInputRef === "function") {
        externalInputRef(el);
      } else if (externalInputRef && "current" in externalInputRef) {
        (externalInputRef as React.MutableRefObject<HTMLInputElement | null>).current = el;
      }
    },
    [externalInputRef]
  );
  const pillInputId = React.useId();

  const pills: Option[] = useMemo(() => {
    if (!value || !Array.isArray(value)) return [];
    return value;
  }, [value]);

  const addPillTokens = (tokens: string[]) => {
    const existingSet = new Set(pills.map((p) => String(p.value).trim()));
    const newItems: Option[] = [];
    for (const t of tokens) {
      const trimmed = t.trim();
      if (trimmed.length > 0 && !existingSet.has(trimmed)) {
        existingSet.add(trimmed);
        newItems.push({ value: trimmed, label: trimmed });
      }
    }
    if (newItems.length > 0) {
      onChange([...pills, ...newItems]);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      e.stopPropagation();
      if (inputText.trim().length > 0) {
        addPillTokens(inputText.split(","));
        setInputText("");
        setShowMenu(false);
      }
    } else if (e.key === "Backspace" && inputText === "") {
      if (pills.length > 0) {
        e.preventDefault();
        onChange(pills.slice(0, pills.length - 1));
      } else {
        if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) {
          e.preventDefault();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        setShowMenu(false);
        onBackspaceEmpty?.();
      }
    } else if (e.key === "Escape" && showMenu) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent?.stopPropagation?.();
      setShowMenu(false);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasteData = e.clipboardData.getData("text");
    if (pasteData) {
      e.preventDefault();
      const tokens = pasteData.split(/[\r\n,\t]+/);
      addPillTokens(tokens);
      setInputText("");
      setShowMenu(false);
    }
  };

  const handleBlur = () => {
    if (inputText.trim().length > 0) {
      addPillTokens(inputText.split(","));
      setInputText("");
    }
    setTimeout(() => setShowMenu(false), 200);
  };

  const removePill = (idx: number) => {
    const next = [...pills];
    next.splice(idx, 1);
    onChange(next);
  };

  const filtered = useMemo(() => {
    if (!distinctSuggestions || distinctSuggestions.length === 0) return [];
    const text = (inputText || "").trim().toLowerCase();
    const existingSet = new Set(
      pills.map((p) => String(p.value).toLowerCase())
    );
    const candidates = distinctSuggestions.filter(
      (s) => !existingSet.has(s.toLowerCase())
    );
    if (!text) return candidates.slice(0, 50);
    return candidates
      .filter((s) => s.toLowerCase().includes(text))
      .slice(0, 50);
  }, [distinctSuggestions, inputText, pills]);

  const handleSelectSuggestion = (s: string) => {
    addPillTokens([s]);
    setInputText("");
    setShowMenu(false);
    localInputRef.current?.focus();
  };

  return (
    <div className="filter-val-wrapper">
      <div
        className="filter-pill-container"
        onClick={() => localInputRef.current?.focus()}
      >
        {pills.map((p, idx) => (
          <span key={`${p.value}-${idx}`} className="filter-pill-tag">
            <span className="filter-pill-tag-text">{String(p.label)}</span>
            <button
              type="button"
              className="filter-pill-tag-remove"
              aria-label={`Remove ${String(p.label)}`}
              onClick={(e) => {
                e.stopPropagation();
                removePill(idx);
              }}
              title={`Remove ${String(p.label)}`}
            >
              &times;
            </button>
          </span>
        ))}
        <label htmlFor={pillInputId} className="sr-only">
          Filter list values
        </label>
        <input
          id={pillInputId}
          ref={setMergedInputRef}
          type="text"
          className="filter-pill-inline-input"
          aria-label="Filter list values"
          value={inputText}
          disabled={disabled}
          placeholder={pills.length === 0 ? placeholder : "+"}
          onChange={(e) => {
            const v = e.target.value;
            if (distinctSuggestions?.includes(v)) {
              addPillTokens([v]);
              setInputText("");
              setShowMenu(false);
            } else {
              setInputText(v);
              setShowMenu(true);
            }
          }}
          onFocus={() => {
            setShowMenu(true);
            onFocus?.();
            onOpen?.();
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onBlur={handleBlur}
        />
      </div>
      {showMenu && filtered.length > 0 && !disabled && (
        <div className="filter-suggest-menu">
          {filtered.map((s, idx) => (
            <div
              key={`${s}-${idx}`}
              className="filter-suggest-item"
              onMouseDown={(e) => {
                e.preventDefault();
                handleSelectSuggestion(s);
              }}
              title={s}
            >
              + {s}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export interface SingleValueSuggestInputProps {
  value: string;
  placeholder?: string;
  disabled?: boolean;
  distinctSuggestions?: string[];
  inputRef?: React.Ref<HTMLInputElement>;
  onBackspaceEmpty?: () => void;
  onFocus?: () => void;
  onOpen?: () => void;
  onChange: (val: string) => void;
}

export const SingleValueSuggestInput: React.FC<SingleValueSuggestInputProps> = ({
  value,
  placeholder = "Value",
  disabled = false,
  distinctSuggestions = [],
  inputRef,
  onBackspaceEmpty,
  onFocus,
  onOpen,
  onChange,
}) => {
  const [showMenu, setShowMenu] = useState(false);
  const [inputText, setInputText] = useState(value);
  const singleInputId = React.useId();

  useEffect(() => {
    setInputText(value);
  }, [value]);

  const filtered = useMemo(() => {
    if (!distinctSuggestions || distinctSuggestions.length === 0) return [];
    const text = (inputText || "").trim().toLowerCase();
    if (!text) return distinctSuggestions.slice(0, 50);
    return distinctSuggestions
      .filter((s) => s.toLowerCase().includes(text))
      .slice(0, 50);
  }, [distinctSuggestions, inputText]);

  const handleSelect = (s: string) => {
    setInputText(s);
    onChange(s);
    setShowMenu(false);
  };

  return (
    <div className="filter-val-wrapper">
      <label htmlFor={singleInputId} className="sr-only">
        Filter value
      </label>
      <input
        id={singleInputId}
        ref={inputRef}
        className="bp4-input filter-editor-value"
        type="text"
        aria-label="Filter value"
        placeholder={placeholder}
        disabled={disabled}
        value={inputText}
        onChange={(e) => {
          const v = e.target.value;
          setInputText(v);
          onChange(v);
          setShowMenu(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Backspace") {
            const curVal = e.currentTarget.value;
            if (curVal === "") {
              if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) {
                e.preventDefault();
                return;
              }
              e.preventDefault();
              e.stopPropagation();
              setShowMenu(false);
              onBackspaceEmpty?.();
            }
          } else if (e.key === "Escape" && showMenu) {
            e.preventDefault();
            e.stopPropagation();
            e.nativeEvent?.stopPropagation?.();
            setShowMenu(false);
          }
        }}
        onFocus={() => {
          setShowMenu(true);
          onFocus?.();
          onOpen?.();
        }}
        onBlur={() => setTimeout(() => setShowMenu(false), 200)}
        dir="auto"
      />
      {showMenu && filtered.length > 0 && !disabled && (
        <div className="filter-suggest-menu">
          {filtered.map((s, idx) => (
            <div
              key={`${s}-${idx}`}
              className="filter-suggest-item"
              onMouseDown={(e) => {
                e.preventDefault();
                handleSelect(s);
              }}
              title={s}
            >
              {s}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};


interface ColumnSelectOption {
  value: string;
  label: string;
  colType: string;
  parentPath?: string;
  isJsonField?: boolean;
}

interface OperatorSelectOption {
  value: reltab.RelOp;
  label: string;
}

const MENU_VIRTUALIZE_THRESHOLD = 80;
const MENU_ITEM_HEIGHT_PX = 30;
const MENU_OVERSCAN_ITEMS = 5;
const MENU_MAX_HEIGHT_PX = 240;

const VirtualizedMenuList: React.FC<MenuListProps<ColumnSelectOption, false>> = (
  props
) => {
  const { children, maxHeight, innerRef, innerProps } = props;
  const items = React.Children.toArray(children);
  const [scrollTop, setScrollTop] = useState<number>(0);

  useEffect(() => {
    setScrollTop(0);
  }, [items.length]);

  if (items.length <= MENU_VIRTUALIZE_THRESHOLD) {
    return <components.MenuList {...props} />;
  }

  const containerMaxHeight = Math.min(
    maxHeight || MENU_MAX_HEIGHT_PX,
    MENU_MAX_HEIGHT_PX
  );
  const totalHeight = items.length * MENU_ITEM_HEIGHT_PX;
  const visibleCount = Math.ceil(containerMaxHeight / MENU_ITEM_HEIGHT_PX);
  const maxStart = Math.max(0, items.length - 1);
  const startIdx = Math.min(
    maxStart,
    Math.max(
      0,
      Math.floor(scrollTop / MENU_ITEM_HEIGHT_PX) - MENU_OVERSCAN_ITEMS
    )
  );
  const endIdx = Math.min(
    items.length,
    Math.max(
      startIdx,
      Math.floor(scrollTop / MENU_ITEM_HEIGHT_PX) +
        visibleCount +
        MENU_OVERSCAN_ITEMS
    )
  );
  const offsetTop = startIdx * MENU_ITEM_HEIGHT_PX;

  return (
    <div
      ref={innerRef}
      {...innerProps}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      style={{
        maxHeight: `${containerMaxHeight}px`,
        overflowY: "auto",
        position: "relative",
        paddingTop: 0,
        paddingBottom: 0,
      }}
    >
      <div style={{ height: `${totalHeight}px`, position: "relative" }}>
        <div
          style={{
            position: "absolute",
            top: `${offsetTop}px`,
            left: 0,
            right: 0,
          }}
        >
          {items.slice(startIdx, endIdx).map((child, idx) => (
            <div
              key={startIdx + idx}
              style={{
                height: `${MENU_ITEM_HEIGHT_PX}px`,
                overflow: "hidden",
                boxSizing: "border-box",
              }}
            >
              {child}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

const FilterEditorRowInner: React.FunctionComponent<FilterEditorRowProps> = ({
  appState,
  stateRef,
  schema,
  relExp,
  onDeleteRow,
  onUpdate,
  rowId,
  isSelected,
  onSelectRow,
  onCollapseRow,
  onOpenContextMenu,
  isDragging,
  dropPosition,
  onStartPointerDrag,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
}: FilterEditorRowProps) => {
  const getOpFromRelExp = (re: reltab.RelExp | null): reltab.RelOp | null => {
    if (re && "op" in re) {
      return (re as any).op;
    }
    return null;
  };

  const getColFromRelExp = (re: reltab.RelExp | null): string | null => {
    if (!re) return null;
    if (typeof (re as any).lhsCol === "function") {
      try {
        return (re as any).lhsCol();
      } catch {
        // fallback
      }
    }
    if ((re as any).lhs?.colName) return (re as any).lhs.colName;
    if ((re as any).arg?.colName) return (re as any).arg.colName;
    return null;
  };

  const [columnId, setColumnId] = useState(getColFromRelExp(relExp));
  const [op, setOp] = useState(getOpFromRelExp(relExp));
  const [value, setValue] = useState(
    relExp && "op" in relExp ? getExpVal(relExp as any) : null
  );
  const [editingBlockSql, setEditingBlockSql] = useState<boolean>(false);
  const [blockSqlDraft, setBlockSqlDraft] = useState<string>(() =>
    relExp && (relExp as any).expType === "RawSqlRelExp"
      ? String((relExp as any).sqlPredicate || "")
      : ""
  );

  // Track the last relExp emitted by this row so emitting `null` for an incomplete
  // draft (e.g. after deleting the last value character) does not reset columnId/op.
  const lastEmittedRelExpRef = useRef<reltab.RelExp | null | undefined>(relExp);
  const colSelectRef = useRef<any>(null);
  const opSelectRef = useRef<any>(null);
  const valueInputRef = useRef<HTMLInputElement | null>(null);
  const pendingFocusRef = useRef<"col" | "op" | "val" | null>(null);
  const [colMenuOpen, setColMenuOpen] = useState<boolean>(false);
  const [opMenuOpen, setOpMenuOpen] = useState<boolean>(false);
  const [colInputText, setColInputText] = useState<string>("");
  const [opInputText, setOpInputText] = useState<string>("");

  useEffect(() => {
    if (relExp === lastEmittedRelExpRef.current) {
      return;
    }
    lastEmittedRelExpRef.current = relExp;
    setColumnId(getColFromRelExp(relExp));
    setOp(getOpFromRelExp(relExp));
    setValue(relExp && "op" in relExp ? getExpVal(relExp as any) : null);
    if (relExp && (relExp as any).expType === "RawSqlRelExp") {
      setBlockSqlDraft(String((relExp as any).sqlPredicate || ""));
      setEditingBlockSql(false);
    }
  }, [relExp]);

  const [distinctSuggestions, setDistinctSuggestions] = useState<string[]>([]);
  const dbc = appState.viewState?.dbc;
  const dsPath = appState.viewState?.dsPath;
  const baseQuery = appState.viewState?.baseQuery;
  const isMountedRef = useRef<boolean>(true);
  const distinctReqSeqRef = useRef<number>(0);
  const loadedTargetRef = useRef<{
    columnId: string;
    dbc: any;
    dsPath: any;
  } | null>(null);
  const loadingTargetRef = useRef<{
    columnId: string;
    dbc: any;
    dsPath: any;
  } | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      distinctReqSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    distinctReqSeqRef.current += 1;
    loadedTargetRef.current = null;
    loadingTargetRef.current = null;
    setDistinctSuggestions([]);
  }, [columnId, dbc, dsPath, baseQuery]);

  const loadDistinctSuggestions = useCallback(async () => {
    if (!columnId || !dbc || !dsPath) {
      return;
    }
    const loaded = loadedTargetRef.current;
    if (
      loaded &&
      loaded.columnId === columnId &&
      loaded.dbc === dbc &&
      loaded.dsPath === dsPath
    ) {
      return;
    }
    const loading = loadingTargetRef.current;
    if (
      loading &&
      loading.columnId === columnId &&
      loading.dbc === dbc &&
      loading.dsPath === dsPath
    ) {
      return;
    }

    const reqId = ++distinctReqSeqRef.current;
    loadingTargetRef.current = { columnId, dbc, dsPath };

    try {
      const baseRep = (baseQuery as any)?._rep;
      const fallbackTbl =
        baseRep?.operator === "table" && typeof baseRep.tableName === "string"
          ? baseRep.tableName
          : typeof (baseQuery as any)?.tableName === "string"
            ? (baseQuery as any).tableName
            : "";
      const tblName =
        typeof dbc.getTableName === "function"
          ? await dbc.getTableName(dsPath)
          : fallbackTbl;
      if (!tblName) {
        loadingTargetRef.current = null;
        return;
      }
      if (!isMountedRef.current || distinctReqSeqRef.current !== reqId) return;
      const vals = await getOrLoadDistinctValues(
        dbc,
        tblName,
        columnId,
        (updatedVals) => {
          if (isMountedRef.current && distinctReqSeqRef.current === reqId) {
            setDistinctSuggestions(updatedVals);
          }
        }
      );
      if (isMountedRef.current && distinctReqSeqRef.current === reqId) {
        loadedTargetRef.current = { columnId, dbc, dsPath };
        loadingTargetRef.current = null;
        if (vals && vals.length > 0) {
          setDistinctSuggestions(vals);
        }
      }
    } catch {
      if (distinctReqSeqRef.current === reqId) {
        loadingTargetRef.current = null;
      }
    }
  }, [columnId, dbc, dsPath, baseQuery]);

  /* validate row and notify if valid */
  const handleUpdate = (
    nextColumnId: string | null,
    nextOp: reltab.RelOp | null,
    nextValue: reltab.Scalar | Option[]
  ) => {
    if (onUpdate) {
      if (validRow(nextColumnId, nextOp, nextValue, schema)) {
        const nextRelExp = mkRelExp(nextColumnId!, nextOp!, nextValue!, schema);
        lastEmittedRelExpRef.current = nextRelExp;
        onUpdate(nextRelExp);
      } else {
        lastEmittedRelExpRef.current = null;
        onUpdate(null);
      }
    }
  };

  // TODO: nextValue can have a tighter type; look up API
  // to AsyncSelect
  const handleSelectChange = (nextValue: any) => {
    setValue(nextValue);
    handleUpdate(columnId, op, nextValue);
  };

  const handleNumericValueChange = (
    nextValue: number,
    nextValueAsString: string
  ) => {
    const parsedVal =
      nextValueAsString.trim() === "" || isNaN(nextValue) ? null : nextValue;
    setValue(parsedVal);
    handleUpdate(columnId, op, parsedVal);
  };

  const handleValueChange = (nextValue: any) => {
    let val = nextValue;
    if (typeof val === "bigint") {
      const num = Number(val);
      val = Number.isSafeInteger(num) ? num : val.toString();
    }
    setValue(val);
    handleUpdate(columnId, op, val);
  };

  const handleDeleteRow = (opts?: { fromKeyboard?: boolean }) => {
    if (onDeleteRow) {
      onDeleteRow(opts);
    }
  };

  const handleStepBackFromValue = () => {
    setOp(null);
    setValue(null);
    setOpInputText("");
    setOpMenuOpen(true);
    pendingFocusRef.current = "op";
    handleUpdate(columnId, null, null);
  };

  const handleStepBackFromOperator = () => {
    setOpMenuOpen(false);
    setOpInputText("");
    setColumnId(null);
    setOp(null);
    setValue(null);
    setColInputText("");
    setColMenuOpen(true);
    pendingFocusRef.current = "col";
    handleUpdate(null, null, null);
  };

  const handleStepBackFromColumn = () => {
    setColMenuOpen(false);
    setColInputText("");
    handleDeleteRow({ fromKeyboard: true });
  };

  const colOptions: ColumnSelectOption[] = useMemo(() => {
    const columnChoices = schema && schema.columns ? schema.columns : [];
    return columnChoices.map((cid) => {
      let colTypeName = "";
      try {
        colTypeName =
          schema && schema.columnType ? schema.columnType(cid).sqlTypeName : "";
      } catch {
        colTypeName = "";
      }
      return {
        value: cid,
        label: schema && schema.displayName ? schema.displayName(cid) : cid,
        colType: colTypeName,
      };
    });
  }, [schema]);

  const selectedColOpt: ColumnSelectOption | null = useMemo(() => {
    const exact =
      colOptions.find((opt) => opt.value === columnId) ||
      colOptions.find(
        (opt) =>
          columnId && opt.value.toLowerCase() === columnId.toLowerCase()
      );
    if (exact) return exact;
    if (!columnId) return null;
    const parsedJson = parseVirtualJsonCol(columnId, schema);
    if (parsedJson) {
      return {
        value: columnId,
        label: parsedJson.leafName,
        colType: "JSON",
        parentPath: parsedJson.baseCol,
        isJsonField: true,
      };
    }
    return {
      value: columnId,
      label: columnId,
      colType: "FIELD",
    };
  }, [colOptions, columnId, schema]);

  const effectiveColOptions = useMemo(() => {
    if (
      selectedColOpt &&
      !colOptions.some((opt) => opt.value === selectedColOpt.value)
    ) {
      return [selectedColOpt, ...colOptions];
    }
    return colOptions;
  }, [colOptions, selectedColOpt]);

  const handleColSelectChange = (selected: ColumnSelectOption | null) => {
    const nextColId = selected ? selected.value : null;
    setColumnId(nextColId);
    setOp(null);
    setValue(null);
    setColMenuOpen(false);
    setColInputText("");
    if (nextColId != null) {
      setOpInputText("");
      setOpMenuOpen(true);
      pendingFocusRef.current = "op";
    }
    handleUpdate(nextColId, null, null);
  };

  const handleOpSelectChange = (selected: OperatorSelectOption | null) => {
    const nextOp = selected ? selected.value : null;
    setOp(nextOp);
    setOpMenuOpen(false);
    setOpInputText("");
    let nextVal = value;
    if ((nextOp === "IN" || nextOp === "NOTIN") && nextVal != null) {
      if (!Array.isArray(nextVal)) {
        nextVal = [{ value: nextVal, label: String(nextVal) }];
        setValue(nextVal);
      }
    } else if (nextOp !== "IN" && nextOp !== "NOTIN" && Array.isArray(nextVal)) {
      nextVal = nextVal.length > 0 ? (nextVal[0]?.value ?? null) : null;
      setValue(nextVal);
    }
    if (nextOp != null && reltab.opIsBinary(nextOp)) {
      pendingFocusRef.current = "val";
    }
    handleUpdate(columnId, nextOp, nextVal);
  };

  const handleColKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape" && colMenuOpen) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent?.stopPropagation?.();
      setColMenuOpen(false);
      return;
    }
    if (e.key === "Backspace") {
      const targetVal =
        typeof (e.target as HTMLInputElement | null)?.value === "string"
          ? (e.target as HTMLInputElement).value
          : "";
      if (targetVal.length > 0 || colInputText.length > 0) {
        return;
      }
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (columnId !== null) {
        setColumnId(null);
        setOp(null);
        setValue(null);
        setColMenuOpen(true);
        pendingFocusRef.current = "col";
        handleUpdate(null, null, null);
      } else {
        handleStepBackFromColumn();
      }
    }
  };

  const handleOpKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape" && opMenuOpen) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent?.stopPropagation?.();
      setOpMenuOpen(false);
      return;
    }
    if (e.key === "Backspace") {
      const targetVal =
        typeof (e.target as HTMLInputElement | null)?.value === "string"
          ? (e.target as HTMLInputElement).value
          : "";
      if (targetVal.length > 0 || opInputText.length > 0) {
        return;
      }
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (op !== null) {
        setOp(null);
        setValue(null);
        setOpMenuOpen(true);
        pendingFocusRef.current = "op";
        handleUpdate(columnId, null, null);
      } else {
        handleStepBackFromOperator();
      }
    }
  };

  const colSelectStyles = {
    control: (provided: any) => ({
      ...provided,
      background: "transparent",
      border: "none",
      minHeight: "24px",
      height: "24px",
      fontSize: "12px",
      boxShadow: "none",
      cursor: "pointer",
      "&:hover": {
        background: "var(--hig-fill-quaternary, rgba(116, 116, 128, 0.08))",
      },
    }),
    valueContainer: (provided: any) => ({
      ...provided,
      minHeight: "24px",
      height: "24px",
      padding: "0 6px",
    }),
    input: (provided: any) => ({
      ...provided,
      margin: "0px",
      padding: "0px",
      fontSize: "12px",
      color: "var(--hig-label, var(--md-sys-color-on-surface, inherit))",
    }),
    singleValue: (provided: any) => ({
      ...provided,
      fontSize: "12px",
      fontWeight: 600,
      color: "var(--hig-label, var(--md-sys-color-on-surface, #1c1c1e))",
    }),
    placeholder: (provided: any) => ({
      ...provided,
      fontSize: "12px",
      color: "var(--hig-label-secondary, var(--md-sys-color-on-surface-variant, #3c3c43))",
    }),
    indicatorSeparator: () => ({
      display: "none",
    }),
    indicatorsContainer: (provided: any) => ({
      ...provided,
      height: "24px",
    }),
    menu: (provided: any) => ({
      ...provided,
      zIndex: 9999,
      fontSize: "12px",
      minWidth: "220px",
      borderRadius: "var(--hig-radius-squircle-md, 10px)",
      backgroundColor: "var(--hig-bg-elevated-high, #ffffff)",
      border: "1px solid var(--hig-separator-opaque, #d1d1d6)",
      boxShadow:
        "var(--hig-shadow-menu, 0 10px 28px rgba(15, 23, 42, 0.18))",
    }),
    option: (provided: any, state: any) => ({
      ...provided,
      padding: "5px 8px",
      borderRadius: "6px",
      backgroundColor: state.isSelected
        ? "var(--pulex-group-data-soft, rgba(0, 122, 255, 0.10))"
        : state.isFocused
          ? "var(--hig-fill-quaternary, rgba(116, 116, 128, 0.08))"
          : "transparent",
      color: state.isSelected
        ? "var(--pulex-group-data-text, #004494)"
        : "var(--hig-label, #1c1c1e)",
      fontWeight: state.isSelected ? 600 : 400,
      cursor: "pointer",
    }),
  };

  const colSelectId = `pulex-filter-col-${rowId}`;
  const opSelectId = `pulex-filter-op-${rowId}`;
  const validationId = `pulex-filter-val-${rowId}`;

  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;
    if (target === "col") {
      if (
        colSelectRef.current &&
        typeof colSelectRef.current.focus === "function"
      ) {
        colSelectRef.current.focus();
      } else if (typeof document !== "undefined") {
        (document.getElementById(colSelectId) as HTMLElement | null)?.focus?.();
      }
    } else if (target === "op") {
      if (
        opSelectRef.current &&
        typeof opSelectRef.current.focus === "function"
      ) {
        opSelectRef.current.focus();
      } else if (typeof document !== "undefined") {
        (document.getElementById(opSelectId) as HTMLElement | null)?.focus?.();
      }
    } else if (target === "val") {
      valueInputRef.current?.focus?.();
    }
  }, [columnId, op, colMenuOpen, opMenuOpen, colSelectId, opSelectId]);

  const opSelectStyles = {
    control: (provided: any, state: any) => ({
      ...provided,
      background: "transparent",
      border: "none",
      minHeight: "24px",
      height: "24px",
      fontSize: "12px",
      boxShadow: "none",
      opacity: state.isDisabled ? 0.55 : 1,
      cursor: state.isDisabled ? "not-allowed" : "pointer",
      "&:hover": {
        background: state.isDisabled
          ? "transparent"
          : "var(--hig-fill-quaternary, rgba(116, 116, 128, 0.08))",
      },
    }),
    valueContainer: (provided: any) => ({
      ...provided,
      minHeight: "24px",
      height: "24px",
      padding: "0 6px",
    }),
    input: (provided: any) => ({
      ...provided,
      margin: "0px",
      padding: "0px",
      fontSize: "12px",
      color: "var(--hig-label, inherit)",
    }),
    singleValue: (provided: any) => ({
      ...provided,
      fontSize: "12px",
      fontWeight: 600,
      color: "var(--pulex-group-data-text, #004494)",
    }),
    placeholder: (provided: any) => ({
      ...provided,
      fontSize: "12px",
      color: "var(--hig-label-secondary, #3c3c43)",
    }),
    indicatorSeparator: () => ({
      display: "none",
    }),
    indicatorsContainer: (provided: any) => ({
      ...provided,
      height: "24px",
    }),
    menu: (provided: any) => ({
      ...provided,
      zIndex: 9999,
      fontSize: "12px",
      minWidth: "175px",
      borderRadius: "var(--hig-radius-squircle-md, 10px)",
      backgroundColor: "var(--hig-bg-elevated-high, #ffffff)",
      border: "1px solid var(--hig-separator-opaque, #d1d1d6)",
      boxShadow:
        "var(--hig-shadow-menu, 0 10px 28px rgba(15, 23, 42, 0.18))",
    }),
    option: (provided: any, state: any) => ({
      ...provided,
      padding: "5px 8px",
      borderRadius: "6px",
      backgroundColor: state.isSelected
        ? "var(--pulex-group-transform-soft, rgba(201, 106, 0, 0.12))"
        : state.isFocused
          ? "var(--hig-fill-quaternary, rgba(116, 116, 128, 0.08))"
          : "transparent",
      color: state.isSelected
        ? "var(--pulex-group-transform-text, #7a3b00)"
        : "var(--hig-label, #1c1c1e)",
      fontWeight: state.isSelected ? 600 : 400,
      cursor: "pointer",
    }),
  };

  const rowValidationMsg =
    columnId != null &&
    op != null &&
    reltab.opIsBinary(op) &&
    (value == null ||
      value === "" ||
      (Array.isArray(value) && value.length === 0))
      ? "Enter a value for this filter condition."
      : null;

  const colSelect = (
    <div
      className="filter-row-col-select"
      style={{ width: "220px", minWidth: "170px", flex: "0 0 auto" }}
    >
      <label htmlFor={colSelectId} className="sr-only">
        Filter column
      </label>
      <Select<ColumnSelectOption>
        ref={colSelectRef}
        inputId={colSelectId}
        aria-label="Filter column"
        className="filter-col-search-select"
        classNamePrefix="filter-col-search"
        value={selectedColOpt}
        onChange={handleColSelectChange}
        options={effectiveColOptions}
        placeholder="Search column..."
        isClearable={false}
        isSearchable={true}
        backspaceRemovesValue={false}
        menuPlacement="auto"
        menuIsOpen={colMenuOpen}
        onMenuOpen={() => setColMenuOpen(true)}
        onMenuClose={() => setColMenuOpen(false)}
        inputValue={colInputText}
        onInputChange={(val, meta) => {
          if (meta.action === "input-change") {
            setColInputText(val);
            setColMenuOpen(true);
          } else if (
            meta.action === "menu-close" ||
            meta.action === "input-blur" ||
            meta.action === "set-value"
          ) {
            setColInputText("");
          }
        }}
        onKeyDown={handleColKeyDown}
        filterOption={createFilter({ ignoreCase: true, matchFrom: "any" })}
        formatOptionLabel={(opt) => (
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              width: "100%",
              gap: "6px",
            }}
            title={opt.parentPath ? `${opt.parentPath}.${opt.label}` : opt.label}
          >
            <span
              style={{
                fontWeight: 500,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                minWidth: 0,
              }}
            >
              <span
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {opt.label}
              </span>
              {opt.parentPath && (
                <span
                  style={{
                    fontSize: "10px",
                    opacity: 0.72,
                    fontWeight: 400,
                    flexShrink: 0,
                  }}
                >
                  ({opt.parentPath})
                </span>
              )}
            </span>
            {opt.colType && (
              <span
                style={{
                  fontSize: "10px",
                  color: "#8a9ba8",
                  marginLeft: "4px",
                  textTransform: "uppercase",
                  flexShrink: 0,
                }}
              >
                {opt.colType}
              </span>
            )}
          </div>
        )}
        styles={colSelectStyles}
        components={{ MenuList: VirtualizedMenuList }}
      />
    </div>
  );

  const opDisabled = columnId == null;
  const opOptions: OperatorSelectOption[] = useMemo(() => {
    if (columnId == null) return [];
    const colType = schema.columnType(columnId);
    let ops = reltab.columnTypeOps(colType);
    const isNumOrTime =
      reltab.colIsNumeric(colType) ||
      (colType &&
        (colType.kind === "integer" ||
          colType.kind === "real" ||
          colType.kind === "date" ||
          colType.kind === "timestamp" ||
          (typeof colType.sqlTypeName === "string" &&
            /int|float|double|decimal|numeric|time|date/i.test(
              colType.sqlTypeName
            ))));
    if (isNumOrTime) {
      ops = ops.filter(
        (opc) =>
          !reltab.opIsTextOnly(opc) &&
          opc !== "CONTAINS" &&
          opc !== "NOTCONTAINS" &&
          opc !== "BEGINS" &&
          opc !== "NOTBEGINS" &&
          opc !== "ENDS" &&
          opc !== "NOTENDS"
      );
    }
    return ops.map((opc) => ({
      value: opc,
      label: reltab.opDisplayName(opc),
    }));
  }, [columnId, schema]);

  const selectedOpOpt = useMemo(
    () => opOptions.find((o) => o.value === op) || null,
    [opOptions, op]
  );

  const opSelect = (
    <div className="filter-row-op-select">
      <label htmlFor={opSelectId} className="sr-only">
        Filter operator
      </label>
      <Select<OperatorSelectOption>
        ref={opSelectRef}
        inputId={opSelectId}
        aria-label="Filter operator"
        className="filter-op-search-select"
        classNamePrefix="filter-op-search"
        value={selectedOpOpt}
        onChange={handleOpSelectChange}
        options={opOptions}
        placeholder="Operator..."
        isDisabled={opDisabled}
        isClearable={false}
        isSearchable={true}
        backspaceRemovesValue={false}
        menuPlacement="auto"
        menuIsOpen={opMenuOpen && !opDisabled}
        onMenuOpen={() => {
          if (!opDisabled) setOpMenuOpen(true);
        }}
        onMenuClose={() => setOpMenuOpen(false)}
        inputValue={opInputText}
        onInputChange={(val, meta) => {
          if (meta.action === "input-change") {
            setOpInputText(val);
            if (!opDisabled) setOpMenuOpen(true);
          } else if (
            meta.action === "menu-close" ||
            meta.action === "input-blur" ||
            meta.action === "set-value"
          ) {
            setOpInputText("");
          }
        }}
        onKeyDown={handleOpKeyDown}
        filterOption={createFilter({ ignoreCase: true, matchFrom: "any" })}
        styles={opSelectStyles}
      />
    </div>
  );

  let valDisabled = columnId == null || op == null || !reltab.opIsBinary(op);

  let valInput: JSX.Element | null = null;
  if (columnId != null) {
    const columnType = schema.columnType(columnId);
    if (reltab.colIsNumeric(columnType)) {
      const numValue =
        value == null || (typeof value === "number" && isNaN(value))
          ? ""
          : value;
      valInput = (
        <NumericInput
          className="filter-editor-value"
          fill={true}
          onValueChange={handleNumericValueChange}
          placeholder="Value"
          disabled={valDisabled}
          value={numValue}
          inputRef={(el) => {
            valueInputRef.current = el;
            if (el) el.setAttribute("aria-label", "Filter numeric value");
          }}
          onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
            if (e.key === "Backspace" && e.currentTarget.value === "") {
              if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) {
                e.preventDefault();
                return;
              }
              e.preventDefault();
              e.stopPropagation();
              handleStepBackFromValue();
            }
          }}
        />
      );
    }
    if (valInput == null) {
      const compVal = value == null ? "" : value;

      if (op === "IN" || op === "NOTIN") {
        const compVal = Array.isArray(value) ? (value as Option[]) : [];
        valInput = (
          <MultiTagPillInput
            value={compVal}
            disabled={valDisabled}
            distinctSuggestions={distinctSuggestions}
            inputRef={valueInputRef}
            onBackspaceEmpty={handleStepBackFromValue}
            onFocus={loadDistinctSuggestions}
            onOpen={loadDistinctSuggestions}
            onChange={(nextPills) => handleSelectChange(nextPills)}
          />
        );
      } else {
        valInput = (
          <SingleValueSuggestInput
            value={String(compVal)}
            disabled={valDisabled}
            distinctSuggestions={distinctSuggestions}
            inputRef={valueInputRef}
            onBackspaceEmpty={handleStepBackFromValue}
            onFocus={loadDistinctSuggestions}
            onOpen={loadDistinctSuggestions}
            onChange={(nextVal) => handleValueChange(nextVal)}
          />
        );
      }
    }
  }

  let rowClasses = "filter-editor-row";
  if (isSelected) rowClasses += " is-selected";
  if (isDragging) rowClasses += " is-dragging";
  if (dropPosition === "above") rowClasses += " drop-target-above";
  if (dropPosition === "below") rowClasses += " drop-target-below";

  if (relExp != null && (relExp as any).expType === "RawSqlRelExp") {
    const rawRel = relExp as any;
    const sqlText = String(rawRel.sqlPredicate || "");
    const rawLabel =
      typeof rawRel.label === "string" ? rawRel.label.trim() : "";
    const blockLabel = rawLabel || "SQL Block";
    const compat = checkPresetSchemaCompatibility(
      {
        id:
          typeof rawRel.presetId === "string" && rawRel.presetId
            ? rawRel.presetId
            : rowId,
        name: blockLabel,
        sql: sqlText,
      },
      schema
    );

    const commitBlockSqlEdit = () => {
      const trimmed = blockSqlDraft.trim();
      setEditingBlockSql(false);
      if (trimmed && trimmed !== sqlText) {
        onUpdate(
          new reltab.RawSqlRelExp(trimmed, rawRel.label, rawRel.presetId)
        );
      } else {
        setBlockSqlDraft(sqlText);
      }
    };

    return (
      <div
        className={`${rowClasses} filter-editor-row--query-block`}
        onClick={onSelectRow}
        onContextMenu={(e) => {
          if (onOpenContextMenu) {
            e.preventDefault();
            e.stopPropagation();
            onOpenContextMenu(e.clientX, e.clientY);
          }
        }}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        data-rule-id={rowId}
        data-query-block-id={
          typeof rawRel.presetId === "string" ? rawRel.presetId : undefined
        }
      >
        <div
          className="filter-drag-handle"
          onMouseDown={(e) => onStartPointerDrag?.(e, true)}
          onClick={(e) => e.stopPropagation()}
          title="Drag up/down to reorder, or drag into/out of groups"
        >
          <span className="bp4-icon bp4-icon-drag-handle-vertical" />
        </div>

        <span className="filter-arc-filter-icon" aria-hidden="true">
          <svg
            width="13"
            height="13"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M2.2 3h11.6L9.5 8.1v4.2l-3 1.3V8.1L2.2 3Z" />
          </svg>
        </span>

        <div className="filter-editor-row-predicate filter-query-block-predicate">
          <span className="filter-query-block-badge">BLOCK</span>
          <span className="filter-arc-filter-fn">MatchesFilter(</span>
          <span className="filter-query-block-name" title={blockLabel}>
            {blockLabel}
          </span>
          <span className="filter-arc-filter-fn">)</span>
          {editingBlockSql ? (
            <input
              type="text"
              className="bp4-input filter-query-block-sql-input"
              aria-label="Edit query block SQL"
              value={blockSqlDraft}
              autoFocus
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setBlockSqlDraft(e.target.value)}
              onBlur={commitBlockSqlEdit}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  commitBlockSqlEdit();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setBlockSqlDraft(sqlText);
                  setEditingBlockSql(false);
                }
              }}
            />
          ) : (
            <button
              type="button"
              className="filter-query-block-sql-btn"
              title={`${sqlText} (click to edit SQL)`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectRow?.();
                setBlockSqlDraft(sqlText);
                setEditingBlockSql(true);
              }}
            >
              <code>{sqlText}</code>
            </button>
          )}
          {!compat.compatible && compat.missingCols.length > 0 && (
            <span
              className="filter-query-block-missing"
              title={`Missing columns in current dataset: ${compat.missingCols.join(
                ", "
              )}`}
            >
              Missing: {compat.missingCols.slice(0, 2).join(", ")}
              {compat.missingCols.length > 2
                ? ` +${compat.missingCols.length - 2}`
                : ""}
            </span>
          )}
        </div>

        <div className="filter-row-actions">
          {onOpenContextMenu && (
            <Button
              className="bp4-minimal filter-btn-more"
              icon="more"
              small
              aria-label="Condition actions"
              title="Condition actions (Right-click)"
              onClick={(e: any) => {
                e.stopPropagation();
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                onOpenContextMenu(rect.left, rect.bottom + 4);
              }}
            />
          )}
          <Button
            className="bp4-minimal filter-btn-delete"
            icon="cross"
            small
            intent="danger"
            aria-label="Delete query block"
            title="Delete query block"
            onClick={(e: any) => {
              e.stopPropagation();
              handleDeleteRow();
            }}
          />
        </div>
      </div>
    );
  }

  const isExpanded = isSelected !== false;

  const formatPlainValue = (): string => {
    if (op != null && reltab.opIsUnary(op)) return "";
    if (Array.isArray(value)) {
      if (value.length === 0) return "(value)";
      const items = value.map((v: any) =>
        v && typeof v === "object" && "label" in v ? String(v.label) : String(v)
      );
      return `[${items.join(", ")}]`;
    }
    if (value != null && String(value) !== "") return String(value);
    return columnId || op ? "(value)" : "";
  };

  if (!isExpanded) {
    const fieldInfo = columnId ? formatFilterFieldLabel(columnId, schema) : null;
    const fieldDisplay = fieldInfo
      ? fieldInfo.parentPath
        ? `${fieldInfo.parentPath}.${fieldInfo.label}`
        : fieldInfo.label
      : "";
    const opDisplay = op != null ? reltab.opDisplayName(op) : "";
    const valDisplay = formatPlainValue();
    const isEmptyDraft = !columnId && !op && !valDisplay;

    return (
      <div
        className={`${rowClasses} is-plain-leaf`}
        onMouseDown={(e) => onStartPointerDrag?.(e, false)}
        onClick={(e) => {
          e.stopPropagation();
          onSelectRow?.();
        }}
        onContextMenu={(e) => {
          if (onOpenContextMenu) {
            e.preventDefault();
            e.stopPropagation();
            onOpenContextMenu(e.clientX, e.clientY);
          }
        }}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        data-rule-id={rowId}
        title="Click to edit inline · Drag to reorder · Right-click for menu"
      >
        <div
          className="filter-drag-handle filter-plain-drag-handle"
          onMouseDown={(e) => onStartPointerDrag?.(e, true)}
          onClick={(e) => e.stopPropagation()}
          title="Drag to reorder or move into another group"
        >
          <span className="bp4-icon bp4-icon-drag-handle-vertical" />
        </div>
        <span className="filter-arc-leaf-dot" aria-hidden="true" />
        <span className="filter-arc-plain-leaf">
          {isEmptyDraft ? (
            <span className="filter-arc-empty-hint">
              (empty condition &mdash; click to edit)
            </span>
          ) : (
            <>
              <span className="filter-arc-field-bold">
                {fieldDisplay || "(column)"}
              </span>
              <span className="filter-arc-op-plain">
                {opDisplay || "(op)"}
              </span>
              {valDisplay && (
                <span className="filter-arc-val-plain">{valDisplay}</span>
              )}
            </>
          )}
        </span>
        <div className="filter-row-actions">
          {onOpenContextMenu && (
            <Button
              className="bp4-minimal filter-btn-more"
              icon="more"
              small
              aria-label="Condition actions"
              title="Condition actions (Right-click)"
              onClick={(e: any) => {
                e.stopPropagation();
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                onOpenContextMenu(rect.left, rect.bottom + 4);
              }}
            />
          )}
          <Button
            className="bp4-minimal filter-btn-delete"
            icon="cross"
            small
            intent="danger"
            aria-label="Delete condition"
            title="Delete condition"
            onClick={(e: any) => {
              e.stopPropagation();
              handleDeleteRow();
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      className={`${rowClasses} is-inline-strip`}
      onClick={(e) => {
        e.stopPropagation();
        onSelectRow?.();
      }}
      onContextMenu={(e) => {
        if (onOpenContextMenu) {
          e.preventDefault();
          e.stopPropagation();
          onOpenContextMenu(e.clientX, e.clientY);
        }
      }}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      data-rule-id={rowId}
    >
      <span className="filter-arc-leaf-dot" aria-hidden="true" />
      <div
        className="filter-drag-handle"
        onMouseDown={(e) => onStartPointerDrag?.(e, true)}
        onClick={(e) => e.stopPropagation()}
        title="Drag up/down to reorder, or drag into/out of groups"
      >
        <span className="bp4-icon bp4-icon-drag-handle-vertical" />
      </div>

      <div
        className="filter-editor-row-predicate filter-vc-strip"
        aria-describedby={rowValidationMsg ? validationId : undefined}
      >
        <div className="filter-vc-cell filter-vc-cell--col">{colSelect}</div>
        <div className="filter-vc-cell filter-vc-cell--op">{opSelect}</div>
        <div className="filter-vc-cell filter-vc-cell--val">{valInput}</div>
      </div>

      {rowValidationMsg && (
        <span
          id={validationId}
          className="pulex-inline-validation"
          role="alert"
        >
          {rowValidationMsg}
        </span>
      )}

      {onCollapseRow && (
        <button
          type="button"
          className="filter-vc-done-btn"
          title="Collapse row to compact summary (Esc)"
          onClick={(e) => {
            e.stopPropagation();
            onCollapseRow();
          }}
        >
          Done
        </button>
      )}

      <div className="filter-row-actions">
        {onOpenContextMenu && (
          <Button
            className="bp4-minimal filter-btn-more"
            icon="more"
            small
            aria-label="Condition actions"
            title="Condition actions (Right-click)"
            onClick={(e: any) => {
              e.stopPropagation();
              const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
              onOpenContextMenu(rect.left, rect.bottom + 4);
            }}
          />
        )}
        <Button
          className="bp4-minimal filter-btn-delete"
          icon="cross"
          small
          intent="danger"
          aria-label="Delete condition"
          title="Delete condition"
          onClick={(e: any) => {
            e.stopPropagation();
            handleDeleteRow();
          }}
        />
      </div>
    </div>
  );
};

export const FilterEditorRow = React.memo(FilterEditorRowInner);

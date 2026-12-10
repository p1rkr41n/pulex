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
  onDeleteRow: () => void;
  onUpdate: (fe: reltab.RelExp | null) => void;
  rowId: string;
  isSelected?: boolean;
  onSelectRow?: () => void;
  isDragging?: boolean;
  dropPosition?: "above" | "below" | null;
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
  onFocus?: () => void;
  onOpen?: () => void;
  onChange: (nextValue: Option[]) => void;
}

export const MultiTagPillInput: React.FC<MultiTagPillInputProps> = ({
  value,
  placeholder = "+ Type or paste list...",
  disabled = false,
  distinctSuggestions = [],
  onFocus,
  onOpen,
  onChange,
}) => {
  const [inputText, setInputText] = useState("");
  const [showMenu, setShowMenu] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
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
    } else if (e.key === "Backspace" && inputText === "" && pills.length > 0) {
      e.preventDefault();
      onChange(pills.slice(0, pills.length - 1));
    } else if (e.key === "Escape") {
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
    inputRef.current?.focus();
  };

  return (
    <div className="filter-val-wrapper">
      <div
        className="filter-pill-container"
        onClick={() => inputRef.current?.focus()}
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
          ref={inputRef}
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
  onFocus?: () => void;
  onOpen?: () => void;
  onChange: (val: string) => void;
}

export const SingleValueSuggestInput: React.FC<SingleValueSuggestInputProps> = ({
  value,
  placeholder = "Value",
  disabled = false,
  distinctSuggestions = [],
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
  isDragging,
  dropPosition,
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

  useEffect(() => {
    setColumnId(getColFromRelExp(relExp));
    setOp(getOpFromRelExp(relExp));
    setValue(relExp && "op" in relExp ? getExpVal(relExp as any) : null);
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
        const relExp = mkRelExp(nextColumnId!, nextOp!, nextValue!, schema);
        onUpdate(relExp);
      } else {
        onUpdate(null);
      }
    }
  };

  const handleColumnSelect = (event: any) => {
    const sval = event.target.value;
    const nextColumnId = sval === "" ? null : sval;
    setColumnId(sval === "" ? null : sval);
    setOp(null);
    setValue(null);
    handleUpdate(nextColumnId, null, null);
  };

  const handleOpSelect = (event: any) => {
    const sval = event.target.value;
    const nextOp = sval === "" ? null : sval;
    setOp(nextOp);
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
    handleUpdate(columnId, nextOp, nextVal);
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

  const handleDeleteRow = () => {
    if (onDeleteRow) {
      onDeleteRow();
    }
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

  const selectedColOpt = useMemo(
    () =>
      colOptions.find((opt) => opt.value === columnId) ||
      colOptions.find(
        (opt) =>
          columnId && opt.value.toLowerCase() === columnId.toLowerCase()
      ) ||
      null,
    [colOptions, columnId]
  );

  const handleColSelectChange = (selected: ColumnSelectOption | null) => {
    const nextColId = selected ? selected.value : null;
    setColumnId(nextColId);
    setOp(null);
    setValue(null);
    handleUpdate(nextColId, null, null);
  };

  const colSelectStyles = {
    control: (provided: any, state: any) => ({
      ...provided,
      background: "var(--md-sys-color-surface-container-low, #fff)",
      borderColor: state.isFocused
        ? "var(--md-sys-color-outline, #64748b)"
        : "var(--md-sys-color-outline-variant, #ced9e0)",
      minHeight: "28px",
      height: "28px",
      fontSize: "12px",
      boxShadow: "none",
      "&:hover": {
        borderColor: "var(--md-sys-color-outline, #64748b)",
      },
    }),
    valueContainer: (provided: any) => ({
      ...provided,
      minHeight: "28px",
      height: "28px",
      padding: "0 6px",
    }),
    input: (provided: any) => ({
      ...provided,
      margin: "0px",
      padding: "0px",
      fontSize: "12px",
      color: "var(--md-sys-color-on-surface, inherit)",
    }),
    singleValue: (provided: any) => ({
      ...provided,
      fontSize: "12px",
      color: "var(--md-sys-color-on-surface, #182026)",
    }),
    placeholder: (provided: any) => ({
      ...provided,
      fontSize: "12px",
      color: "var(--md-sys-color-on-surface-variant, #8a9ba8)",
    }),
    indicatorSeparator: () => ({
      display: "none",
    }),
    indicatorsContainer: (provided: any) => ({
      ...provided,
      height: "28px",
    }),
    menu: (provided: any) => ({
      ...provided,
      zIndex: 9999,
      fontSize: "12px",
      minWidth: "220px",
      backgroundColor: "var(--md-sys-color-surface-container, #fff)",
      boxShadow:
        "0 0 0 1px var(--md-sys-color-outline-variant, rgba(16, 22, 26, 0.1)), 0 4px 8px rgba(0, 0, 0, 0.2)",
    }),
    option: (provided: any, state: any) => ({
      ...provided,
      padding: "5px 8px",
      backgroundColor: state.isSelected
        ? "var(--md-sys-color-primary, #137cbd)"
        : state.isFocused
          ? "var(--md-sys-color-surface-container-high, #ebf1f5)"
          : "transparent",
      color: state.isSelected
        ? "var(--md-sys-color-on-primary, #fff)"
        : "var(--md-sys-color-on-surface, #182026)",
      cursor: "pointer",
    }),
  };

  const colSelectId = `pulex-filter-col-${rowId}`;
  const opSelectId = `pulex-filter-op-${rowId}`;
  const validationId = `pulex-filter-val-${rowId}`;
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
        inputId={colSelectId}
        className="filter-col-search-select"
        classNamePrefix="filter-col-search"
        value={selectedColOpt}
        onChange={handleColSelectChange}
        options={colOptions}
        placeholder="Search column..."
        isClearable={false}
        isSearchable={true}
        filterOption={createFilter({ ignoreCase: true, matchFrom: "any" })}
        formatOptionLabel={(opt) => (
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              width: "100%",
            }}
          >
            <span
              style={{
                fontWeight: 500,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {opt.label}
            </span>
            {opt.colType && (
              <span
                style={{
                  fontSize: "10px",
                  color: "#8a9ba8",
                  marginLeft: "8px",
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

  let opChoices: JSX.Element[] = [];
  let opDisabled = false;
  if (columnId != null) {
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
    opChoices = ops.map((opc, idx) => (
      <option key={"relop-" + idx} value={opc}>
        {reltab.opDisplayName(opc)}
      </option>
    ));
  } else {
    opDisabled = true;
  }
  const opVal = op === null ? "" : op;
  const opSelect = (
    <div className="bp4-select filter-row-op-select">
      <label htmlFor={opSelectId} className="sr-only">
        Filter operator
      </label>
      <select
        id={opSelectId}
        aria-label="Filter operator"
        value={opVal}
        disabled={opDisabled}
        onChange={(event) => handleOpSelect(event)}
      >
        <option value="">Operator...</option>
        {opChoices}
      </select>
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
            if (el) el.setAttribute("aria-label", "Filter numeric value");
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

  return (
    <div
      className={rowClasses}
      onClick={onSelectRow}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      data-rule-id={rowId}
    >
      <div
        className="filter-drag-handle"
        draggable={true}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        title="Drag up/down to reorder, or drag into/out of groups"
      >
        <span className="bp4-icon bp4-icon-drag-handle-vertical" />
      </div>

      <div
        className="filter-editor-row-predicate"
        aria-describedby={rowValidationMsg ? validationId : undefined}
      >
        {colSelect}
        {opSelect}
        {valInput}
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

      <div className="filter-row-actions">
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

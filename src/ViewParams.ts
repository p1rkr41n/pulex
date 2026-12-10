import * as Immutable from "immutable";
import * as _ from "lodash";
import { Path, PathTree } from "aggtree";
import { QueryExp, ColumnType } from "reltab"; // eslint-disable-line
import * as reltab from "reltab"; // eslint-disable-line

import { TextFormatOptions } from "./TextFormatOptions";
import { NumFormatOptions } from "./NumFormatOptions";
import {
  CellFormatter,
  ClickHandler,
  ClickHandlerAppContext,
  FormatOptions,
} from "./FormatOptions";

export type SortDirectionState = "none" | "asc" | "desc";

/**
 * Compute the next sortKey array when cycling a column through 3 states:
 * none (=) -> asc -> desc -> none (=).
 * When options.multi is false, sorting a column clears other sorted columns.
 */
export function computeNextSortKey(
  sortKey: Array<[string, boolean]>,
  cid: string,
  options?: { multi?: boolean }
): Array<[string, boolean]> {
  const arr = Array.isArray(sortKey) ? sortKey : [];
  const multi = options?.multi ?? true;
  const idx = arr.findIndex((entry) => entry[0] === cid);
  const nextState: SortDirectionState =
    idx === -1 ? "asc" : arr[idx][1] ? "desc" : "none";

  if (multi) {
    if (nextState === "asc") {
      return [...arr, [cid, true]];
    }
    if (nextState === "desc") {
      const nextArr = arr.slice();
      nextArr[idx] = [cid, false];
      return nextArr;
    }
    return arr.filter((entry) => entry[0] !== cid);
  }

  if (nextState === "asc") {
    return [[cid, true]];
  }
  if (nextState === "desc") {
    return [[cid, false]];
  }
  return [];
}

/**
 * Immutable representation of user-configurable view parameters
 *
 */

type AggMap = {
  [cid: string]: reltab.AggFn;
};

type FormatsMap = Immutable.Map<string, FormatOptions>; // deserialize a formatter by examining its type member:

const deserializeFormatOptions = (
  jsObj: any
): FormatOptions | undefined | null => {
  let ret;

  if (jsObj.type === "TextFormatOptions") {
    ret = new TextFormatOptions(jsObj);
  } else if (jsObj.type === "NumFormatOptions") {
    ret = new NumFormatOptions(jsObj);
  } else {
    console.error("could not deserialize FormatOptions: ", jsObj);
    ret = null;
  }

  return ret;
};

// formatting defaults, keyed by column type:
export interface FormatDefaultsProps {
  [index: string]: FormatOptions; // index is really ColumnKind
  string: TextFormatOptions;
  integer: NumFormatOptions;
  real: NumFormatOptions;
  boolean: NumFormatOptions;
}

const defaultFormatDefaultProps: FormatDefaultsProps = {
  string: new TextFormatOptions(),
  integer: new NumFormatOptions({
    decimalPlaces: 0,
    formatMethod: "toLocaleString",
  }),
  real: new NumFormatOptions(),
  boolean: new NumFormatOptions({
    decimalPlaces: 0,
  }), // for now...
};

class FormatDefaults extends Immutable.Record(defaultFormatDefaultProps) {
  static deserialize(jsObj: any) {
    const initMap = {
      string: new TextFormatOptions(jsObj["string"]),
      integer: new NumFormatOptions(jsObj["integer"]),
      real: new NumFormatOptions(jsObj["real"]),
      boolean: new NumFormatOptions(jsObj["boolean"]),
    };
    return new FormatDefaults(initMap);
  }
}

export interface ViewParamsProps {
  showRoot: boolean;
  showColumnHistograms: boolean;
  displayColumns: Array<string>; // array of column ids to display, in order

  vpivots: Array<string>; // array of columns to pivot

  pivotLeafColumn: string | undefined | null;
  sortKey: Array<[string, boolean]>;
  openPaths: PathTree;
  aggMap: AggMap;
  defaultFormats: FormatDefaults;
  columnFormats: FormatsMap;
  showHiddenCols: boolean;
  filterExp: reltab.FilterExp; // toggle element membership in array:
  omniSearch: string;
}

const defaultViewParamsProps: ViewParamsProps = {
  showRoot: false,
  showColumnHistograms: false,
  displayColumns: [],
  vpivots: [],
  pivotLeafColumn: null,
  sortKey: [],
  openPaths: new PathTree(),
  aggMap: {},
  // overrides of agg fns
  defaultFormats: new FormatDefaults(),
  columnFormats: Immutable.Map<string, FormatOptions>(),
  showHiddenCols: false,
  filterExp: new reltab.FilterExp(),
  omniSearch: "",
};

const defaultCellFormatter =
  (ct: ColumnType): CellFormatter =>
  (val?: any): string => {
    return ct.stringRender(val);
  };

const defaultClickHandler = (
  appContext: ClickHandlerAppContext,
  row: number,
  column: number,
  val: any
) => {};

export class ViewParams
  extends Immutable.Record(defaultViewParamsProps)
  implements ViewParamsProps
{
  public readonly showRoot!: boolean;
  public readonly showColumnHistograms!: boolean;
  public readonly displayColumns!: Array<string>; // array of column ids to display, in order
  public readonly vpivots!: Array<string>; // array of columns to pivot

  public readonly pivotLeafColumn!: string | undefined | null;
  public readonly sortKey!: Array<[string, boolean]>;
  public readonly openPaths!: PathTree;
  public readonly aggMap!: AggMap;
  public readonly defaultFormats!: FormatDefaults;
  public readonly columnFormats!: FormatsMap;
  public readonly showHiddenCols!: boolean;
  public readonly filterExp!: reltab.FilterExp;
  public readonly omniSearch!: string;

  toggleArrElem(propName: string, cid: string): ViewParams {
    const arr = this.get(propName as keyof ViewParamsProps) as any[];
    const idx = arr.indexOf(cid);
    let nextArr;

    if (idx === -1) {
      // not shown, so add it:
      nextArr = arr.concat([cid]);
    } else {
      // otherwise remove it:
      nextArr = arr.slice();
      nextArr.splice(idx, 1);
    }

    return this.set(propName as keyof ViewParamsProps, nextArr) as ViewParams;
  }

  toggleShown(cid: string): ViewParams {
    return this.toggleArrElem("displayColumns", cid);
  }

  togglePivot(cid: string): ViewParams {
    const oldPivots = this.vpivots;
    return this.toggleArrElem("vpivots", cid).trimOpenPaths(oldPivots);
  }

  setVPivots(newPivots: Array<string>): ViewParams {
    const oldPivots = this.vpivots;
    return (this.set("vpivots", newPivots) as ViewParams).trimOpenPaths(
      oldPivots
    );
  }
  /*
   * after updating vpivots, trim openPaths
   */

  trimOpenPaths(oldPivots: Array<string>): ViewParams {
    const matchDepth = _.findIndex(
      _.zip(this.vpivots, oldPivots),
      ([p1, p2]) => p1 !== p2
    );

    return this.set(
      "openPaths",
      this.openPaths.trimToDepth(matchDepth)
    ) as ViewParams;
  }

  cycleSort(cid: string, multi: boolean = true): ViewParams {
    const nextArr = computeNextSortKey(this.sortKey, cid, { multi });
    return this.set("sortKey", nextArr) as ViewParams;
  }

  toggleSort(cid: string): ViewParams {
    const arr = this.sortKey;
    const idx = arr.findIndex((entry) => entry[0] === cid);
    let nextArr;

    if (idx === -1) {
      // not shown, so add it:
      nextArr = arr.concat([[cid, true]]);
    } else {
      // otherwise remove it:
      nextArr = arr.slice();
      nextArr.splice(idx, 1);
    }

    return this.set("sortKey", nextArr) as ViewParams;
  }

  setSortDir(cid: string, asc: boolean): ViewParams {
    const arr = this.sortKey;
    const idx = arr.findIndex((entry) => entry[0] === cid);
    let nextArr: [string, boolean][];

    if (idx === -1) {
      console.warn("viewParam.setSortDir: called for non-sort col ", cid);
      return this;
    } else {
      // otherwise remove it:
      nextArr = arr.slice();
      nextArr[idx] = [cid, asc];
    }

    return this.set("sortKey", nextArr!) as ViewParams;
  }

  openPath(path: Path): ViewParams {
    return this.set("openPaths", this.openPaths.open(path)) as ViewParams;
  }

  closePath(path: Path): ViewParams {
    return this.set("openPaths", this.openPaths.close(path)) as ViewParams;
  }

  getAggFn(schema: reltab.Schema, cid: string): reltab.AggFn {
    let aggFn = this.aggMap[cid];

    if (aggFn == null) {
      aggFn = reltab.defaultAggFn(schema.columnType(cid));
    }

    return aggFn;
  }

  setAggFn(cid: string, cidAgg: reltab.AggFn): ViewParams {
    let nextAggMap: AggMap = {};
    Object.assign(nextAggMap, this.aggMap);
    nextAggMap[cid] = cidAgg;
    return this.set("aggMap", nextAggMap) as ViewParams;
  }

  getColumnFormat(schema: reltab.Schema, cid: string): FormatOptions {
    let formatOpts: FormatOptions | undefined = this.columnFormats.get(cid);

    if (formatOpts == null) {
      try {
        const ct = schema.columnType(cid);
        if (ct) {
          formatOpts = this.defaultFormats.get(ct.kind);
        }
      } catch {
        formatOpts = this.defaultFormats.get("string");
      }
    }

    return (
      formatOpts || (this.defaultFormats.get("string") as FormatOptions)
    );
  }

  getColumnFormatter(schema: reltab.Schema, cid: string): CellFormatter {
    try {
      const cf = this.getColumnFormat(schema, cid);
      return cf.getFormatter();
    } catch {
      return (val: any) => (val == null ? "" : String(val));
    }
  }

  getColumnClassName(schema: reltab.Schema, cid: string): string | null {
    try {
      const cf = this.getColumnFormat(schema, cid);
      return cf?.getClassName() ?? null;
    } catch {
      return null;
    }
  }

  getClickHandler(schema: reltab.Schema, cid: string): ClickHandler {
    const cf = this.getColumnFormat(schema, cid);
    return cf?.getClickHandler() ?? defaultClickHandler;
  }

  setColumnFormat(cid: string, opts: any): ViewParams {
    const nextFmts = this.columnFormats.set(cid, opts);
    return this.set("columnFormats", nextFmts) as ViewParams;
  }

  static deserialize(js: any): ViewParams {
    const { defaultFormats, openPaths, filterExp, columnFormats, ...rest } = js;
    const defaultFormatsObj = FormatDefaults.deserialize(defaultFormats);
    const openPathsObj = new PathTree(openPaths._rep);
    let filterExpObj;

    if (filterExp) {
      filterExpObj = reltab.FilterExp.deserialize(filterExp);
    } else {
      filterExpObj = new reltab.FilterExp();
    }

    const deserColumnFormats = _.mapValues(
      columnFormats,
      deserializeFormatOptions
    ); // drop column formats that we couldn't deserialize;
    // prevents us from falling over on older, malformed
    // saved per-column format options.

    const deserColumnFormatsNN = _.pickBy(deserColumnFormats);

    let columnFormatsMap = Immutable.Map(deserColumnFormatsNN);
    const baseVP = new ViewParams(rest);
    const retVP = baseVP
      .set("defaultFormats", defaultFormatsObj)
      .set("openPaths", openPathsObj)
      .set("filterExp", filterExpObj)
      .set("columnFormats", columnFormatsMap as FormatsMap);
    return retVP as ViewParams;
  }
}

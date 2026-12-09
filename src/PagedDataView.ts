import * as reltab from "reltab";
/*
 * PagedDataView with fixed 1,000 rows pagination
 * and a 5-page sliding buffer (2 before + 1 current + 2 after = max 5,000 rows)
 */

export const MAX_ROW_CACHE = 256;

export interface DataRow {
  _isLeaf: boolean;
  _depth: number;
  _pivot: string;
  _isOpen: boolean;
  [columnId: string]: reltab.Scalar;
}

export interface PivotRowContext {
  nPivots: number;
  showRoot: boolean;
  openPaths?: { isOpen(path: Array<string | null>): boolean } | null;
  rowSynthesizer?: (rawRow: reltab.Row, itemIndex: number) => DataRow;
}

export class PagedDataView {
  schema: reltab.Schema;
  totalRowCount: number;
  offset: number; // sliding buffer starting row index in database
  currentPage: number; // 1-indexed current page
  pageSize: number; // rows per page (1,000)
  isPartialCache: boolean;
  tableRep?: reltab.TableRep;
  pivotContext?: PivotRowContext | null;
  private itemsArray: Array<DataRow> | null;
  private rowCache: Map<number, DataRow>;
  private _rawDataProxy?: Array<DataRow>;

  constructor(
    schema: reltab.Schema,
    totalRowCount: number,
    offset: number,
    items: Array<DataRow> | reltab.TableRep,
    currentPage: number = 1,
    pageSize: number = 1000,
    isPartialCache: boolean = false,
    pivotContext?: PivotRowContext | null
  ) {
    this.schema = schema;
    this.totalRowCount = totalRowCount;
    this.offset = offset;
    this.currentPage = currentPage;
    this.pageSize = pageSize;
    this.isPartialCache = isPartialCache;
    this.pivotContext = pivotContext ?? null;
    this.rowCache = new Map<number, DataRow>();

    if (Array.isArray(items)) {
      this.itemsArray = items;
      this.tableRep = undefined;
    } else {
      this.itemsArray = null;
      this.tableRep = items;
    }
  }

  get rawData(): Array<DataRow> {
    if (this.itemsArray !== null) {
      return this.itemsArray;
    }
    if (!this._rawDataProxy) {
      const len = this.getItemCount();
      const target: Array<DataRow> = new Array(len);
      const view = this;
      const parseIdx = (prop: string | symbol): number => {
        if (typeof prop !== "string") return -1;
        if (!/^(0|[1-9]\d*)$/.test(prop)) return -1;
        const idx = Number(prop);
        return idx >= 0 && idx < len ? idx : -1;
      };
      this._rawDataProxy = new Proxy(target, {
        get(t, prop, receiver) {
          if (prop === Symbol.iterator) {
            return function* () {
              for (let i = 0; i < len; i++) {
                const item = view.getBufferItem(i);
                if (item !== null) yield item;
              }
            };
          }
          const idx = parseIdx(prop);
          if (idx !== -1) {
            return view.getBufferItem(idx);
          }
          return Reflect.get(t, prop, receiver);
        },
        has(t, prop) {
          if (parseIdx(prop) !== -1) return true;
          return Reflect.has(t, prop);
        },
        getOwnPropertyDescriptor(t, prop) {
          const idx = parseIdx(prop);
          if (idx !== -1) {
            return {
              enumerable: true,
              configurable: true,
              writable: false,
              value: view.getBufferItem(idx),
            };
          }
          return Reflect.getOwnPropertyDescriptor(t, prop);
        },
        ownKeys(t) {
          const keys: Array<string | symbol> = new Array(len);
          for (let i = 0; i < len; i++) {
            keys[i] = String(i);
          }
          const targetKeys = Reflect.ownKeys(t);
          for (let i = 0; i < targetKeys.length; i++) {
            const k = targetKeys[i];
            if (parseIdx(k) === -1) {
              keys.push(k);
            }
          }
          return keys;
        },
      });
    }
    return this._rawDataProxy;
  }

  getRowCacheSize(): number {
    return this.rowCache.size;
  }

  withPage(newPage: number): PagedDataView {
    const source: Array<DataRow> | reltab.TableRep =
      this.itemsArray !== null
        ? this.itemsArray
        : (this.tableRep as reltab.TableRep);
    return new PagedDataView(
      this.schema,
      this.totalRowCount,
      this.offset,
      source,
      newPage,
      this.pageSize,
      this.isPartialCache,
      this.pivotContext
    );
  }

  withSchema(nextSchema: reltab.Schema): PagedDataView {
    const source: Array<DataRow> | reltab.TableRep =
      this.itemsArray !== null
        ? this.itemsArray
        : this.tableRep && typeof (this.tableRep as any).withSchema === "function"
        ? (this.tableRep as any).withSchema(nextSchema)
        : (this.tableRep as reltab.TableRep);
    return new PagedDataView(
      nextSchema,
      this.totalRowCount,
      this.offset,
      source,
      this.currentPage,
      this.pageSize,
      this.isPartialCache,
      this.pivotContext
    );
  }

  // Returns number of rows on current page (up to pageSize) for SlickGrid rendering
  getLength(): number {
    const pageStart = (this.currentPage - 1) * this.pageSize;
    if (pageStart >= this.totalRowCount) {
      return 0;
    }
    const nominalLen = Math.min(this.pageSize, this.totalRowCount - pageStart);
    if (this.isPartialCache) {
      const overlapStart = Math.max(pageStart, this.offset);
      const overlapEnd = Math.min(
        pageStart + nominalLen,
        this.offset + this.getItemCount()
      );
      return Math.max(0, overlapEnd - overlapStart);
    }
    return nominalLen;
  }

  getOffset(): number {
    return (this.currentPage - 1) * this.pageSize;
  }

  getItemCount(): number {
    if (this.itemsArray !== null) {
      return this.itemsArray.length;
    }
    if (this.tableRep) {
      return typeof (this.tableRep as any).getLength === "function"
        ? (this.tableRep as any).getLength()
        : this.tableRep.rowData.length;
    }
    return 0;
  }

  getGlobalIndex(pageIndex: number): number {
    return (this.currentPage - 1) * this.pageSize + pageIndex;
  }

  private synthesizeRow(rawRow: reltab.Row, itemIndex: number): DataRow {
    if (this.pivotContext?.rowSynthesizer) {
      return this.pivotContext.rowSynthesizer(rawRow, itemIndex);
    }
    const row: any = { ...(rawRow || {}) };
    const nPivots = this.pivotContext?.nPivots ?? 0;
    const showRoot = this.pivotContext?.showRoot ?? false;
    const flatNoRoot = nPivots === 0 && !showRoot;
    const depth = Number(row._depth ?? 0);
    row._depth = depth;
    row._id = itemIndex;
    if (flatNoRoot) {
      row._isLeaf = true;
      row._isOpen = false;
      row._parentId = null;
    } else {
      const path: Array<string | null> = [];
      for (let i = 0; i < depth; i++) {
        path.push((row["_path" + i] as string | null) ?? null);
      }
      row._isOpen = this.pivotContext?.openPaths
        ? Boolean(this.pivotContext.openPaths.isOpen(path))
        : false;
      row._isLeaf = depth > nPivots;
      let parentId: number | null = null;
      if (depth > 0 && this.tableRep) {
        const arrowTbl = (this.tableRep as any).arrowTable;
        const depthCol =
          arrowTbl && typeof arrowTbl.getChild === "function"
            ? arrowTbl.getChild("_depth")
            : null;
        if (depthCol) {
          for (let k = itemIndex - 1; k >= 0; k--) {
            if (Number(depthCol.get(k) ?? 0) === depth - 1) {
              parentId = k;
              break;
            }
          }
        }
      }
      row._parentId = parentId;
    }
    if (row._pivot === undefined) {
      row._pivot = "";
    }
    return row as DataRow;
  }

  private getBufferItem(itemIndex: number): DataRow | null {
    const count = this.getItemCount();
    if (itemIndex < 0 || itemIndex >= count) {
      return null;
    }
    if (this.itemsArray !== null) {
      return this.itemsArray[itemIndex] ?? null;
    }
    if (!this.tableRep) {
      return null;
    }
    const cached = this.rowCache.get(itemIndex);
    if (cached !== undefined) {
      this.rowCache.delete(itemIndex);
      this.rowCache.set(itemIndex, cached);
      return cached;
    }
    const rawRow =
      typeof (this.tableRep as any).getRow === "function"
        ? (this.tableRep as any).getRow(itemIndex)
        : this.tableRep.rowData[itemIndex];
    const dataRow = this.synthesizeRow(rawRow, itemIndex);
    this.rowCache.set(itemIndex, dataRow);
    if (this.rowCache.size > MAX_ROW_CACHE) {
      const oldestKey = this.rowCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.rowCache.delete(oldestKey);
      }
    }
    return dataRow;
  }

  getItem(pageIndex: number): DataRow | null {
    if (pageIndex < 0 || pageIndex >= this.getLength()) {
      return null;
    }
    const globalIdx = this.getGlobalIndex(pageIndex);
    const itemIndex = globalIdx - this.offset;
    return this.getBufferItem(itemIndex);
  }

  getItemMetadata(index: number): any {
    let ret: any = {};
    const item = this.getItem(index);

    if (item && !item._isLeaf) {
      ret.cssClasses = "grid-aggregate-row";
    }

    return ret;
  }
}

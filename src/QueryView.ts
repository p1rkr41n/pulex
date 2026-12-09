import * as Immutable from "immutable";
import * as reltab from "reltab";
/*
 * State needed for a scollable view of a reltab query
 */

export interface QueryViewProps {
  baseQuery: reltab.QueryExp | null;
  query: reltab.QueryExp | null;
  fullRowQuery: reltab.QueryExp | null;
  histoMap: reltab.ColumnHistogramMap | null;
  rowCount: number;
  baseRowCount: number;
  filterRowCount: number;
  viewRequest?: any | null;
}

const defaultQueryViewProps: QueryViewProps = {
  baseQuery: null,
  query: null,
  fullRowQuery: null,
  histoMap: null,
  rowCount: 0,
  // The following fields are just for auxiliary info in footer
  baseRowCount: 0,
  filterRowCount: 0,
  viewRequest: null,
};

export class QueryView
  extends Immutable.Record(defaultQueryViewProps)
  implements QueryViewProps
{
  public readonly baseQuery!: reltab.QueryExp;
  public readonly query!: reltab.QueryExp;
  public readonly fullRowQuery!: reltab.QueryExp | null;
  public readonly histoMap!: reltab.ColumnHistogramMap;
  public readonly rowCount!: number;
  public readonly baseRowCount!: number;
  public readonly filterRowCount!: number;
  public readonly viewRequest!: any | null;
}

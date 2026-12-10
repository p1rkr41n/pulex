export type NumericSummaryStats = {
  statsType: "numeric";
  min: number | null;
  max: number | null;
  approxUnique: number | null;
  count: number;
  pctNull: number | null;
};

export type TextSummaryStats = {
  statsType: "text";
  min: number | null;
  max: number | null;
  approxUnique: number | null;
  count: number;
  pctNull: number | null;
};

export type ColumnStatsMap = Record<
  string,
  NumericSummaryStats | TextSummaryStats | null
>;

export interface Bin {
  lower: number;
  upper: number;
}

export interface NumericColumnHistogramData {
  colId: string;
  niceMinVal: number;
  niceMaxVal: number;
  binCount: number;
  binWidth: number;
  binData: number[];
  brushMinVal: number;
  brushMaxVal: number;
}

export type ColumnHistogramMap = {
  [colId: string]: NumericColumnHistogramData;
};

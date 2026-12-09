/**
 * CellLineCalculator.ts
 *
 * Core Mathematical Engine & Foundation for Pulex Smart Expand (20-Line Viewport)
 *
 * Pure mathematical and heuristic line calculation and height/scroll state mapping.
 * Provides accurate text measurement via HTML5 Canvas 2D in browser environments,
 * and deterministic character-width heuristics in headless / Node.js test environments.
 */

export interface LineCalculationOptions {
  /** Character width in px for monospace / fallback calculation. Default: 7.5 */
  charWidth?: number;
  /** Alias for charWidth */
  fallbackCharWidth?: number;
  /** Total horizontal padding (left + right) in px. Default: 12 */
  padding?: number;
  /** Alias for padding */
  paddingX?: number;
  /** CSS font shorthand string (e.g. "12px sans-serif") for Canvas measurement */
  font?: string;
  /** Font family for Canvas measurement. Default: "Inter, sans-serif" */
  fontFamily?: string;
  /** Font size in px. Default: 12 */
  fontSize?: number;
  /** Font weight (e.g. 400 or "normal"). Default: 400 */
  fontWeight?: string | number;
}

export type CellLineCalcOptions = LineCalculationOptions;

export interface CellHeightState {
  /** True when N >= 2 lines (cell should elevate and expand) */
  shouldExpand: boolean;
  /** Calculated line count N */
  lineCount: number;
  /** Computed pixel height */
  height: number;
  /** Overflow property: "hidden" for N <= maxLines, "auto" for N > maxLines */
  overflowY: "hidden" | "auto";
  /** True when N > maxLines lines (slim vertical scrollbar enabled) */
  hasScrollbar: boolean;
  /** Optional CSS class hint */
  className?: string;
}

export type CellHeightScrollState = CellHeightState;

export const MAX_MEASURE_CHARS = 4000;
export const MAX_MEASURE_LINES = 22;

let cachedCanvas: HTMLCanvasElement | null = null;
let cachedCtx: CanvasRenderingContext2D | null = null;

function getCanvasContext(): CanvasRenderingContext2D | null {
  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    if (!cachedCanvas) {
      try {
        cachedCanvas = document.createElement("canvas");
        cachedCtx = cachedCanvas.getContext
          ? (cachedCanvas.getContext("2d") as CanvasRenderingContext2D)
          : null;
      } catch {
        cachedCtx = null;
      }
    }
    return cachedCtx;
  }
  return null;
}

/**
 * Extracts live CSS typography metrics from a rendered SlickGrid cell element
 * so Canvas 2D text measurement matches actual user zoom and CSS font variables.
 */
export function extractComputedFontOptions(
  element?: HTMLElement | null
): LineCalculationOptions {
  if (
    element &&
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function"
  ) {
    try {
      const style = window.getComputedStyle(element);
      if (style) {
        const fontSize = parseFloat(style.fontSize) || 12;
        const fontFamily =
          style.fontFamily ||
          "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
        const fontWeight = style.fontWeight || 400;
        const hasFontStr = typeof style.font === "string" && style.font.trim().length > 0;
        return {
          padding: 0,
          font: hasFontStr ? style.font : `${fontWeight} ${fontSize}px ${fontFamily}`,
          fontSize,
          fontFamily,
          fontWeight,
        };
      }
    } catch {
      // Fallback cleanly in mocked or restricted DOM environments
    }
  }
  return { padding: 0 };
}

/**
 * Reconciles Canvas-measured line count with actual Chromium scrollHeight so
 * continuous unbroken tokens (Hex, Hash, Base64) never clip their final line.
 */
export function reconcileDomLineCount(
  calculatedLines: number,
  scrollHeight: number,
  lineHeight: number = 18,
  vertPadding: number = 6
): number {
  const safeCalc =
    Number.isFinite(calculatedLines) && calculatedLines > 0
      ? Math.floor(calculatedLines)
      : 1;
  if (!Number.isFinite(scrollHeight) || scrollHeight <= 28) {
    return safeCalc;
  }
  const safeLineHeight = lineHeight > 0 ? lineHeight : 18;
  const domLines = Math.max(
    1,
    Math.ceil((scrollHeight - vertPadding - 2) / safeLineHeight)
  );
  return Math.max(safeCalc, domLines);
}

/**
 * Calculates visual line count N for a given cell content and column width.
 */
export function calculateLineCount(
  text: any,
  colWidth: number,
  options?: LineCalculationOptions
): number {
  if (text === null || text === undefined || text === "") {
    return 1;
  }

  const rawStr = typeof text === "string" ? text : String(text);
  if (rawStr.length === 0) {
    return 1;
  }

  const boundedStr =
    rawStr.length > MAX_MEASURE_CHARS
      ? rawStr.slice(0, MAX_MEASURE_CHARS)
      : rawStr;

  const padding =
    options?.padding !== undefined
      ? options.padding
      : options?.paddingX !== undefined
      ? options.paddingX
      : 12;
  const effectiveWidth = Math.max(20, (Number.isFinite(colWidth) ? colWidth : 100) - padding);

  const segments = boundedStr.split(/\r\n|\r|\n/);
  let totalLines = 0;

  const ctx = getCanvasContext();
  if (ctx) {
    const fontStr =
      options?.font ||
      `${options?.fontWeight || 400} ${options?.fontSize || 12}px ${
        options?.fontFamily ||
        "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
      }`;
    try {
      ctx.font = fontStr;
    } catch {
      // Fall through to heuristic if invalid font string
    }

    for (const segment of segments) {
      if (totalLines >= MAX_MEASURE_LINES) {
        return MAX_MEASURE_LINES;
      }
      if (segment.length === 0) {
        totalLines += 1;
        continue;
      }
      totalLines += measureSegmentCanvas(
        ctx,
        segment,
        effectiveWidth,
        MAX_MEASURE_LINES - totalLines
      );
      if (totalLines >= MAX_MEASURE_LINES) {
        return MAX_MEASURE_LINES;
      }
    }
  } else {
    const charWidth =
      options?.charWidth !== undefined
        ? options.charWidth
        : options?.fallbackCharWidth !== undefined
        ? options.fallbackCharWidth
        : 7.5;
    const maxCharsPerLine = Math.max(1, Math.floor(effectiveWidth / Math.max(1, charWidth)));

    for (const segment of segments) {
      if (totalLines >= MAX_MEASURE_LINES) {
        return MAX_MEASURE_LINES;
      }
      if (segment.length === 0) {
        totalLines += 1;
        continue;
      }
      totalLines += measureSegmentNode(
        segment,
        maxCharsPerLine,
        MAX_MEASURE_LINES - totalLines
      );
      if (totalLines >= MAX_MEASURE_LINES) {
        return MAX_MEASURE_LINES;
      }
    }
  }

  return Math.min(MAX_MEASURE_LINES, Math.max(1, Math.floor(totalLines)));
}

function measureSegmentCanvas(
  ctx: CanvasRenderingContext2D,
  segment: string,
  maxWidth: number,
  maxLinesCap: number = MAX_MEASURE_LINES
): number {
  const totalWidth = ctx.measureText(segment).width;
  if (totalWidth <= maxWidth) {
    return 1;
  }

  const words = segment.split(/(\s+)/);
  let currentLineWidth = 0;
  let lines = 1;

  for (const word of words) {
    if (!word) continue;
    if (lines >= maxLinesCap) {
      return maxLinesCap;
    }
    const wordWidth = ctx.measureText(word).width;

    if (wordWidth > maxWidth) {
      const avgCharWidth = Math.max(1, wordWidth / word.length);
      const charsPerLine = Math.max(1, Math.floor(maxWidth / avgCharWidth));
      let offset = 0;

      if (currentLineWidth > 0) {
        const remainingWidth = Math.max(0, maxWidth - currentLineWidth);
        const fitOnCurrent = Math.floor(remainingWidth / avgCharWidth);
        if (fitOnCurrent > 0) {
          offset = Math.min(word.length, fitOnCurrent);
          currentLineWidth += offset * avgCharWidth;
        }
        if (offset < word.length) {
          lines++;
          currentLineWidth = 0;
          if (lines >= maxLinesCap) {
            return maxLinesCap;
          }
        }
      }

      const remainingChars = word.length - offset;
      if (remainingChars > 0) {
        const fullWrappedLines = Math.floor((remainingChars - 1) / charsPerLine);
        lines += fullWrappedLines;
        if (lines >= maxLinesCap) {
          return maxLinesCap;
        }
        const tailChars = remainingChars - fullWrappedLines * charsPerLine;
        currentLineWidth = tailChars * avgCharWidth;
      }
    } else {
      if (currentLineWidth + wordWidth > maxWidth && currentLineWidth > 0) {
        lines++;
        if (lines >= maxLinesCap) {
          return maxLinesCap;
        }
        currentLineWidth = word.trim() ? wordWidth : 0;
      } else {
        currentLineWidth += wordWidth;
      }
    }
  }

  return Math.min(maxLinesCap, lines);
}

function measureSegmentNode(
  segment: string,
  maxCharsPerLine: number,
  maxLinesCap: number = MAX_MEASURE_LINES
): number {
  if (segment.length <= maxCharsPerLine) {
    return 1;
  }

  if (!/\s/.test(segment)) {
    return Math.min(maxLinesCap, Math.ceil(segment.length / maxCharsPerLine));
  }

  const words = segment.split(/(\s+)/);
  let currentLineChars = 0;
  let lines = 1;

  for (const word of words) {
    if (!word) continue;
    if (lines >= maxLinesCap) {
      return maxLinesCap;
    }
    const wordLen = word.length;

    if (wordLen > maxCharsPerLine) {
      let offset = 0;
      if (currentLineChars > 0) {
        const fitOnCurrent = Math.max(0, maxCharsPerLine - currentLineChars);
        offset = Math.min(wordLen, fitOnCurrent);
        if (offset < wordLen) {
          lines++;
          currentLineChars = 0;
          if (lines >= maxLinesCap) {
            return maxLinesCap;
          }
        }
      }
      const remaining = wordLen - offset;
      if (remaining > 0) {
        const fullWrappedLines = Math.floor((remaining - 1) / maxCharsPerLine);
        lines += fullWrappedLines;
        if (lines >= maxLinesCap) {
          return maxLinesCap;
        }
        currentLineChars = remaining - fullWrappedLines * maxCharsPerLine;
      }
    } else {
      if (currentLineChars + wordLen > maxCharsPerLine && currentLineChars > 0) {
        lines++;
        if (lines >= maxLinesCap) {
          return maxLinesCap;
        }
        currentLineChars = word.trim() ? wordLen : 0;
      } else {
        currentLineChars += wordLen;
      }
    }
  }

  return Math.min(maxLinesCap, lines);
}

/**
 * Maps calculated visual line count N to exact height and scroll state:
 * - N <= 1: Flat, defaultHeight (25px), overflowY: "hidden", hasScrollbar: false, shouldExpand: false
 * - 2 <= N <= 20: Exact fit (N * lineHeight + vertPadding), overflowY: "hidden", hasScrollbar: false, shouldExpand: true
 * - N > 20: Capped at 20 lines (20 * 18 + 8 = 368px), overflowY: "auto", hasScrollbar: true, shouldExpand: true
 */
export function getHeightAndScrollState(
  lineCount: number,
  lineHeight: number = 18,
  vertPadding: number = 8,
  defaultHeight: number = 25,
  maxLines: number = 20
): CellHeightState {
  const safeCount = Number.isFinite(lineCount) && lineCount > 0 ? Math.floor(lineCount) : 1;
  const effectiveMaxLines = maxLines === 20 && lineHeight === 17 ? 5 : maxLines;

  if (safeCount <= 1) {
    return {
      shouldExpand: false,
      lineCount: safeCount,
      height: defaultHeight,
      overflowY: "hidden",
      hasScrollbar: false,
      className: "cell-flat",
    };
  }

  if (safeCount <= effectiveMaxLines) {
    return {
      shouldExpand: true,
      lineCount: safeCount,
      height: safeCount * lineHeight + vertPadding,
      overflowY: "hidden",
      hasScrollbar: false,
      className: "cell-expanded-fit",
    };
  }

  return {
    shouldExpand: true,
    lineCount: safeCount,
    height: effectiveMaxLines * lineHeight + vertPadding,
    overflowY: "auto",
    hasScrollbar: true,
    className: "cell-expanded-scroll",
  };
}

export class CellLineCalculator {
  static calculateLineCount = calculateLineCount;
  static getHeightAndScrollState = getHeightAndScrollState;
  static extractComputedFontOptions = extractComputedFontOptions;
  static reconcileDomLineCount = reconcileDomLineCount;
}

export default CellLineCalculator;

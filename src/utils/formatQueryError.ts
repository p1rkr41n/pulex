export interface FormattedQueryError {
  summary: string;
  detail: string;
  isExpandable: boolean;
}

function truncateSummary(text: string, maxLen: number = 180): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

/**
 * Converts verbose DuckDB prepare/query errors (often containing internal
 * `[SELECT COUNT(*) ... FROM (SELECT * FROM "tbl_...") ...]` SQL dumps) into
 * concise plain-English messages while keeping the full diagnostic text in `detail`.
 */
export function formatQueryError(
  rawError: string | null | undefined
): FormattedQueryError {
  const detail = String(rawError || "").trim() || "DuckDB query failed.";

  // 1. Binder Error: Referenced column "X" not found in FROM clause!
  const binderColMatch = detail.match(
    /Binder Error:\s*Referenced column\s+"([^"]+)"\s+not found/i
  );
  if (binderColMatch && binderColMatch[1]) {
    const colName = binderColMatch[1];
    const summary = `Column "${colName}" was not found in this dataset.`;
    return {
      summary,
      detail,
      isExpandable: detail !== summary,
    };
  }

  // 2. Parser / syntax error
  const parserMatch = detail.match(
    /Parser Error:\s*syntax error at or near\s+([^\n]+)/i
  );
  if (parserMatch && parserMatch[1]) {
    const token = parserMatch[1].trim().replace(/^"+|"+$/g, '"');
    const summary = truncateSummary(`SQL syntax error near ${token}.`);
    return {
      summary,
      detail,
      isExpandable: detail !== summary,
    };
  }

  // 3. Conversion Error
  const conversionMatch = detail.match(/Conversion Error:\s*([^\n]+)/i);
  if (conversionMatch && conversionMatch[1]) {
    const msg = conversionMatch[1].split(" LINE ")[0].trim();
    const summary = truncateSummary(`Type conversion failed: ${msg}`);
    return {
      summary,
      detail,
      isExpandable: detail !== summary,
    };
  }

  // 4. Catalog / Table / Invalid Input Error
  const typedErrMatch = detail.match(
    /(Catalog Error|Invalid Input Error|Binder Error|Parser Error):\s*([^\n]+)/i
  );
  if (typedErrMatch && typedErrMatch[2]) {
    const msg = typedErrMatch[2].split(" LINE ")[0].trim();
    const summary = truncateSummary(`${typedErrMatch[1]}: ${msg}`);
    return {
      summary,
      detail,
      isExpandable: detail !== summary,
    };
  }

  // 5. Generic fallback: strip internal `[SELECT ...]` SQL dumps
  let stripped = detail
    .replace(
      /^DuckDB\s+[a-zA-Z ]*error\s*\[SELECT[\s\S]*?\]:\s*/i,
      ""
    )
    .replace(/\s+LINE \d+:[\s\S]*$/, "")
    .trim();

  if (!stripped) {
    stripped = "DuckDB query failed.";
  }

  const summary = truncateSummary(stripped);
  return {
    summary,
    detail,
    isExpandable: detail !== summary,
  };
}

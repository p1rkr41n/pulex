import * as reltab from "reltab";

export interface FilterPreset {
  id: string;
  name: string;
  sql: string;
  description?: string;
  tags?: string[];
  requiredColumns: string[];
  isBuiltIn?: boolean;
  updatedAt: number;
}

export const FILTER_PRESETS_STORAGE_KEY = "pulex-saved-filter-presets";

export const BUILTIN_DFIR_PRESETS: ReadonlyArray<FilterPreset> = [
  {
    id: "builtin-sysmon-proc-create",
    name: "Sysmon process creation",
    sql: '"EventID" IN (1, 4688)',
    description: "Process creation events across Sysmon (1) and Windows Security (4688).",
    tags: ["sysmon", "execution"],
    requiredColumns: ["EventID"],
    isBuiltIn: true,
    updatedAt: 0,
  },
  {
    id: "builtin-rdp-logon",
    name: "RDP logon 4624 / 4625",
    sql: '"EventID" IN (4624, 4625)',
    description: "Successful and failed Windows logon events.",
    tags: ["auth", "lateral-movement"],
    requiredColumns: ["EventID"],
    isBuiltIn: true,
    updatedAt: 0,
  },
  {
    id: "builtin-encoded-powershell",
    name: "Encoded PowerShell -enc",
    sql: "\"CommandLine\" ILIKE '%-enc%' OR \"CommandLine\" ILIKE '%EncodedCommand%'",
    description: "PowerShell invocations with encoded command flags.",
    tags: ["powershell", "execution"],
    requiredColumns: ["CommandLine"],
    isBuiltIn: true,
    updatedAt: 0,
  },
  {
    id: "builtin-sysmon-network",
    name: "Sysmon network connection (EventID 3)",
    sql: '"EventID" = 3',
    description: "Outbound or inbound network connections recorded by Sysmon.",
    tags: ["sysmon", "network"],
    requiredColumns: ["EventID", "DestinationIp", "DestinationPort"],
    isBuiltIn: true,
    updatedAt: 0,
  },
  {
    id: "builtin-scheduled-task",
    name: "Scheduled task creation (4698 / 106)",
    sql: '"EventID" IN (4698, 106)',
    description: "Persistence via Windows scheduled task registration.",
    tags: ["persistence"],
    requiredColumns: ["EventID"],
    isBuiltIn: true,
    updatedAt: 0,
  },
  {
    id: "builtin-lsass-access",
    name: "LSASS process access (Sysmon 10)",
    sql: "\"EventID\" = 10 AND \"TargetImage\" ILIKE '%lsass%'",
    description: "Potential credential dumping targeting lsass.exe.",
    tags: ["credential-access"],
    requiredColumns: ["EventID", "TargetImage"],
    isBuiltIn: true,
    updatedAt: 0,
  },
];

const SQL_KEYWORDS = new Set([
  "AND",
  "OR",
  "NOT",
  "IN",
  "IS",
  "NULL",
  "TRUE",
  "FALSE",
  "LIKE",
  "ILIKE",
  "NOTLIKE",
  "BETWEEN",
  "ESCAPE",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "CAST",
  "AS",
  "VARCHAR",
  "BIGINT",
  "INTEGER",
  "DOUBLE",
  "BOOLEAN",
  "TIMESTAMP",
  "DATE",
  "LOWER",
  "UPPER",
  "TRIM",
  "COALESCE",
]);

export function extractReferencedColumnsFromSql(sql: string): string[] {
  if (!sql || typeof sql !== "string") {
    return [];
  }
  const stripped = sql.replace(/'(?:''|[^'])*'/g, " ");
  const cols = new Set<string>();

  const quotedRe = /"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = quotedRe.exec(stripped)) !== null) {
    if (m[1]) {
      cols.add(m[1]);
    }
  }

  const withoutQuoted = stripped.replace(/"[^"]+"/g, " ");
  const identRe = /\b([A-Za-z_][A-Za-z0-9_]*)\b(?=\s*(?:=|!=|<>|<|>|<=|>=|\bIN\b|\bNOT\b|\bIS\b|\bLIKE\b|\bILIKE\b))/gi;
  while ((m = identRe.exec(withoutQuoted)) !== null) {
    const ident = m[1];
    if (ident && !SQL_KEYWORDS.has(ident.toUpperCase())) {
      cols.add(ident);
    }
  }

  return Array.from(cols);
}

export function suggestPresetNameFromSql(
  sql: string,
  schema?: reltab.Schema | null
): string {
  const trimmed = (sql || "").trim();
  if (!trimmed) {
    return "Custom hunt filter";
  }
  const cols = extractReferencedColumnsFromSql(trimmed);
  if (cols.length > 0) {
    const displayCols = cols.slice(0, 2).map((cid) => {
      if (schema && typeof schema.displayName === "function") {
        try {
          return schema.displayName(cid) || cid;
        } catch {
          return cid;
        }
      }
      return cid;
    });
    const suffix = cols.length > 2 ? ` +${cols.length - 2}` : "";
    return `Filter on ${displayCols.join(", ")}${suffix}`;
  }
  const compact = trimmed.replace(/\s+/g, " ");
  return compact.length > 42 ? `${compact.slice(0, 39)}...` : compact;
}

export function loadUserFilterPresets(): FilterPreset[] {
  try {
    if (typeof localStorage === "undefined" || typeof localStorage.getItem !== "function") {
      return [];
    }
    const raw = localStorage.getItem(FILTER_PRESETS_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((item: any) => item && typeof item.name === "string" && typeof item.sql === "string")
      .map((item: any) => ({
        id: String(item.id || `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`),
        name: String(item.name).trim(),
        sql: String(item.sql),
        description: typeof item.description === "string" ? item.description : undefined,
        tags: Array.isArray(item.tags) ? item.tags.map(String) : undefined,
        requiredColumns: Array.isArray(item.requiredColumns)
          ? item.requiredColumns.map(String)
          : extractReferencedColumnsFromSql(String(item.sql)),
        isBuiltIn: false,
        updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : Date.now(),
      }));
  } catch {
    return [];
  }
}

function persistUserFilterPresets(presets: FilterPreset[]): void {
  try {
    if (typeof localStorage !== "undefined" && typeof localStorage.setItem === "function") {
      localStorage.setItem(FILTER_PRESETS_STORAGE_KEY, JSON.stringify(presets));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function saveUserFilterPreset(input: {
  id?: string;
  name: string;
  sql: string;
  description?: string;
  tags?: string[];
  requiredColumns?: string[];
}): FilterPreset {
  const cleanName = input.name.trim() || "Custom hunt filter";
  const cleanSql = input.sql.trim();
  const reqCols =
    Array.isArray(input.requiredColumns) && input.requiredColumns.length > 0
      ? input.requiredColumns.slice()
      : extractReferencedColumnsFromSql(cleanSql);

  const existing = loadUserFilterPresets();
  const now = Date.now();
  const id = input.id || `user-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const nextPreset: FilterPreset = {
    id,
    name: cleanName,
    sql: cleanSql,
    description: input.description,
    tags: input.tags,
    requiredColumns: reqCols,
    isBuiltIn: false,
    updatedAt: now,
  };

  const idx = existing.findIndex((p) => p.id === id);
  const updated =
    idx >= 0
      ? [...existing.slice(0, idx), nextPreset, ...existing.slice(idx + 1)]
      : [nextPreset, ...existing];
  persistUserFilterPresets(updated);
  return nextPreset;
}

export function deleteUserFilterPreset(id: string): FilterPreset[] {
  const existing = loadUserFilterPresets();
  const next = existing.filter((p) => p.id !== id);
  persistUserFilterPresets(next);
  return next;
}

export function getAllFilterPresets(): FilterPreset[] {
  return [...loadUserFilterPresets(), ...BUILTIN_DFIR_PRESETS];
}

export function exportFilterPresetsJson(presets?: FilterPreset[]): string {
  const list = presets ?? loadUserFilterPresets();
  return JSON.stringify(
    list.map(({ id, name, sql, description, tags, requiredColumns, updatedAt }) => ({
      id,
      name,
      sql,
      description,
      tags,
      requiredColumns,
      updatedAt,
    })),
    null,
    2
  );
}

export function importFilterPresetsJson(jsonText: string): {
  imported: FilterPreset[];
  errors: string[];
} {
  const errors: string[] = [];
  const imported: FilterPreset[] = [];
  try {
    const parsed = JSON.parse(jsonText);
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    for (let i = 0; i < arr.length; i++) {
      const raw = arr[i];
      if (!raw || typeof raw !== "object") {
        errors.push(`Entry ${i + 1} is not an object.`);
        continue;
      }
      if (typeof raw.name !== "string" || !raw.name.trim()) {
        errors.push(`Entry ${i + 1} is missing a preset name.`);
        continue;
      }
      if (typeof raw.sql !== "string" || !raw.sql.trim()) {
        errors.push(`Preset "${raw.name}" is missing a SQL predicate.`);
        continue;
      }
      const saved = saveUserFilterPreset({
        name: raw.name,
        sql: raw.sql,
        description: typeof raw.description === "string" ? raw.description : undefined,
        tags: Array.isArray(raw.tags) ? raw.tags.map(String) : undefined,
        requiredColumns: Array.isArray(raw.requiredColumns)
          ? raw.requiredColumns.map(String)
          : undefined,
      });
      imported.push(saved);
    }
  } catch (err: any) {
    errors.push(err?.message || "Invalid JSON preset payload.");
  }
  return { imported, errors };
}

export interface PresetCompatibilityResult {
  compatible: boolean;
  missingColumns: string[];
  missingCols: string[];
}

export function checkPresetSchemaCompatibility(
  preset: Pick<FilterPreset, "id" | "name" | "sql"> & {
    requiredColumns?: string[];
  },
  schema: reltab.Schema | null | undefined
): PresetCompatibilityResult {
  if (!schema || !Array.isArray(schema.columns)) {
    const req =
      Array.isArray(preset.requiredColumns) && preset.requiredColumns.length > 0
        ? preset.requiredColumns.slice()
        : extractReferencedColumnsFromSql(preset.sql);
    return {
      compatible: req.length === 0,
      missingColumns: req,
      missingCols: req,
    };
  }

  const schemaColsLower = new Set(schema.columns.map((c) => c.toLowerCase()));
  const required =
    Array.isArray(preset.requiredColumns) && preset.requiredColumns.length > 0
      ? preset.requiredColumns
      : extractReferencedColumnsFromSql(preset.sql);

  const missingColumns: string[] = [];
  for (const col of required) {
    if (!schemaColsLower.has(col.toLowerCase())) {
      missingColumns.push(col);
    }
  }

  return {
    compatible: missingColumns.length === 0,
    missingColumns,
    missingCols: missingColumns,
  };
}

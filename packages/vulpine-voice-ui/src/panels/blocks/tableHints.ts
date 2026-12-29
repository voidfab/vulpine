import type { TableSpec } from "@voidfab/vulpine-voice-ui-state";
import { ownProp } from "../../textSanitize";

export const TABLE_ROW_TONES = ["neutral", "positive", "negative", "muted", "total"] as const;
export type TableRowTone = (typeof TABLE_ROW_TONES)[number];

export const TABLE_COLUMN_FORMATS = ["text", "number", "percent", "currency", "duration"] as const;
export type TableColumnFormat = (typeof TABLE_COLUMN_FORMATS)[number];

export type TablePresentationHints = {
  keyColumn?: number;
  rowTones?: readonly (TableRowTone | null)[];
  columnFormats?: readonly (TableColumnFormat | null)[];
  emphasizedRow?: number;
};

export type TableBlockWithHints = TableSpec &
  TablePresentationHints & {
    hints?: TablePresentationHints;
  };

/** A table cell that reads as a number, a time or a quantity is set in the mono face. */
export const NUMERIC_TABLE_CELL = /^[−+\-±]?[$€£]?\d[\d.,:]*\s?(?:[%°a-zA-Z]{1,4})?$/;

const FORBIDDEN_STYLE_KEYS: ReadonlySet<string> = new Set([
  "css",
  "style",
  "styles",
  "stylesheet",
  "classname",
  "class",
  "csstext",
  "inlinestyle",
]);

const ALLOWED_HINT_KEYS: ReadonlySet<string> = new Set(["keyColumn", "rowTones", "columnFormats", "emphasizedRow"]);

const ROW_TONE_CLASS: Readonly<Record<TableRowTone, string | null>> = {
  neutral: null,
  positive: "pnlTonePositive",
  negative: "pnlToneNegative",
  muted: "pnlToneMuted",
  total: "pnlToneTotal",
};

const COLUMN_FORMAT_CLASS: Readonly<Record<TableColumnFormat, readonly string[]>> = {
  text: [],
  number: ["pnlNum"],
  percent: ["pnlNum", "pnlFmtPercent"],
  currency: ["pnlNum", "pnlFmtCurrency"],
  duration: ["pnlNum", "pnlFmtDuration"],
};

function isPlainObject(value: unknown): value is object {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function rejectForbiddenStyles(entries: ReadonlyMap<string, unknown>, context: string): void {
  for (const [key, value] of entries) {
    if (value !== undefined && FORBIDDEN_STYLE_KEYS.has(key.toLowerCase())) {
      throw new Error(`refused untrusted styling field "${key}" on ${context} (CSSV SPEC §11)`);
    }
  }
}

function parseBoundsIndex(value: unknown, limit: number, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value >= limit) {
    throw new Error(`invalid ${name}: expected integer in [0, ${limit})`);
  }
  return value === 0 ? 0 : value;
}

function parseNullableEnumArray<T extends string>(
  value: unknown,
  limit: number,
  limitName: string,
  fieldName: string,
  allowed: readonly T[],
): readonly (T | null)[] {
  if (!Array.isArray(value)) throw new Error(`invalid ${fieldName}: expected an array`);
  if (value.length > limit) {
    throw new Error(`invalid ${fieldName}: length ${value.length} exceeds ${limitName} ${limit}`);
  }
  const out: (T | null)[] = [];
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) {
      throw new Error(`invalid ${fieldName}[${i}]: expected one of ${allowed.join(", ")} or null`);
    }
    const raw: unknown = value[i];
    if (raw === null) {
      out.push(null);
      continue;
    }
    const match = typeof raw === "string" ? allowed.find((item) => item === raw) : undefined;
    if (!match) {
      throw new Error(`invalid ${fieldName}[${i}]: expected one of ${allowed.join(", ")} or null`);
    }
    out.push(match);
  }
  return out;
}

function parseHintsEntries(
  entries: ReadonlyMap<string, unknown>,
  colCount: number,
  rowCount: number,
  rejectUnknown: boolean,
): TablePresentationHints {
  if (rejectUnknown) {
    for (const [key, value] of entries) {
      if (value !== undefined && !ALLOWED_HINT_KEYS.has(key)) {
        throw new Error(`refused unknown table hint field "${key}"`);
      }
    }
  }
  const out: TablePresentationHints = {};
  const keyColumn = entries.get("keyColumn");
  if (keyColumn !== undefined) {
    out.keyColumn = parseBoundsIndex(keyColumn, colCount, "keyColumn");
  }
  const rowTones = entries.get("rowTones");
  if (rowTones !== undefined) {
    out.rowTones = parseNullableEnumArray(rowTones, rowCount, "rowCount", "rowTones", TABLE_ROW_TONES);
  }
  const columnFormats = entries.get("columnFormats");
  if (columnFormats !== undefined) {
    out.columnFormats = parseNullableEnumArray(
      columnFormats,
      colCount,
      "colCount",
      "columnFormats",
      TABLE_COLUMN_FORMATS,
    );
  }
  const emphasizedRow = entries.get("emphasizedRow");
  if (emphasizedRow !== undefined) {
    out.emphasizedRow = parseBoundsIndex(emphasizedRow, rowCount, "emphasizedRow");
  }
  return out;
}

/** Validates `table.v1` presentation hints and blocks untrusted CSS/styling fields (CSSV SPEC §11). */
export function validateTableHints(block: unknown, colCount: number, rowCount: number): TablePresentationHints {
  if (!Number.isInteger(colCount) || colCount < 0) {
    throw new Error("invalid colCount: expected non-negative integer");
  }
  if (!Number.isInteger(rowCount) || rowCount < 0) {
    throw new Error("invalid rowCount: expected non-negative integer");
  }
  if (!isPlainObject(block)) {
    throw new Error("table.v1 block must be an object");
  }
  const blockEntries = new Map<string, unknown>(Object.entries(block));
  rejectForbiddenStyles(blockEntries, "table.v1");

  let merged: TablePresentationHints = {};
  const rawHints = blockEntries.get("hints");
  if (rawHints !== undefined) {
    if (!isPlainObject(rawHints)) {
      throw new Error("table.v1 hints must be a plain object");
    }
    const hintEntries = new Map<string, unknown>(Object.entries(rawHints));
    rejectForbiddenStyles(hintEntries, "table.v1 hints");
    merged = parseHintsEntries(hintEntries, colCount, rowCount, true);
  }

  const topLevel = parseHintsEntries(blockEntries, colCount, rowCount, false);
  return { ...merged, ...topLevel };
}

export function rowClassNames(rowIndex: number, hints?: TablePresentationHints): string | undefined {
  if (!Number.isInteger(rowIndex) || rowIndex < 0) {
    return undefined;
  }
  const classes: string[] = [];
  const rawRowTones = ownProp(hints, "rowTones");
  const tone: unknown =
    Array.isArray(rawRowTones) && Object.hasOwn(rawRowTones, rowIndex) ? rawRowTones[rowIndex] : null;
  if (typeof tone === "string" && Object.hasOwn(ROW_TONE_CLASS, tone)) {
    const toneClass: unknown = Reflect.get(ROW_TONE_CLASS, tone);
    if (typeof toneClass === "string") classes.push(toneClass);
  }
  const emphasizedRow = ownProp(hints, "emphasizedRow");
  if (typeof emphasizedRow === "number" && Number.isInteger(emphasizedRow) && emphasizedRow === rowIndex) {
    classes.push("pnlRowEmph");
  }
  return classes.length > 0 ? classes.join(" ") : undefined;
}

export function cellClassNames(
  colIndex: number,
  cellText: string,
  hints?: TablePresentationHints,
  numericMatch?: boolean,
): string | undefined {
  const validIndex = Number.isInteger(colIndex) && colIndex >= 0;
  const classes: string[] = [];
  const keyColumn = validIndex ? ownProp(hints, "keyColumn") : undefined;
  if (typeof keyColumn === "number" && Number.isInteger(keyColumn) && keyColumn === colIndex) {
    classes.push("pnlKeyCol");
  }
  const rawFormats = validIndex ? ownProp(hints, "columnFormats") : undefined;
  const format: unknown =
    Array.isArray(rawFormats) && Object.hasOwn(rawFormats, colIndex) ? rawFormats[colIndex] : null;
  if (typeof format === "string" && Object.hasOwn(COLUMN_FORMAT_CLASS, format)) {
    const formatClasses: unknown = Reflect.get(COLUMN_FORMAT_CLASS, format);
    if (Array.isArray(formatClasses)) {
      for (const cls of formatClasses) {
        if (typeof cls === "string") classes.push(cls);
      }
    }
  } else {
    const safeText = typeof cellText === "string" ? cellText.trim() : "";
    const isNumeric = numericMatch ?? NUMERIC_TABLE_CELL.test(safeText);
    if (isNumeric) {
      classes.push("pnlNum");
    }
  }
  return classes.length > 0 ? classes.join(" ") : undefined;
}

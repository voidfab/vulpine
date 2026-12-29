// What a counter shows: the locale's own formatting of a value, cut into pieces a wheel can carry or that stand still.
import { hasLoneSurrogate, ownField } from "./clamp";
import { attempt } from "./stage";
import { num } from "./values";

export type Piece = {
  /** Stays the same for the same place in the number, so a changed digit is known from a new one. */
  key: string;
  text: string;
  /** 0 to 9 for a wheel, null for a sign, symbol or separator. */
  digit: number | null;
  /** Part of the left-to-right run of digits, whatever the direction of the text around it. */
  core: boolean;
};

export type Reading = {
  value: number;
  text: string;
  pieces: readonly Piece[];
  numerals: readonly string[];
  dir: "ltr" | "rtl";
};

export type ReadingOptions = { locale: string | string[]; format: Intl.NumberFormatOptions; memo: string };

const FORMAT_KEYS = [
  "style", "currency", "currencyDisplay", "currencySign", "unit", "unitDisplay", "notation", "compactDisplay",
  "signDisplay", "useGrouping", "numberingSystem", "localeMatcher", "roundingMode", "roundingPriority",
  "roundingIncrement", "trailingZeroDisplay", "minimumIntegerDigits", "minimumFractionDigits",
  "maximumFractionDigits", "minimumSignificantDigits", "maximumSignificantDigits",
];
const RTL = /^(?:ar|arc|ckb|dv|fa|he|iw|ks|ps|sd|ug|ur|yi)\b/i;

/** Any finite number, or a string that spells one; everything else is zero. */
export function readValue(value: unknown): number {
  const spelled = typeof value === "string" && value.trim() !== "";
  const n = typeof value === "number" || spelled || typeof value === "bigint" ? Number(value) : 0;
  return Number.isFinite(n) && n !== 0 ? n : 0;
}

export function readOptions(locale: unknown, format: unknown, decimals: unknown, minDigits: unknown): ReadingOptions {
  const picked: Record<string, string | number | boolean> = {};
  for (const key of FORMAT_KEYS) {
    const value = attempt(() => ownField(format, key), undefined);
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") picked[key] = value;
  }
  if (typeof decimals === "number" && Number.isFinite(decimals)) {
    picked.minimumFractionDigits = picked.maximumFractionDigits = Math.round(num(decimals, 0, 20, 0));
    delete picked.minimumSignificantDigits;
    delete picked.maximumSignificantDigits;
  }
  if (typeof minDigits === "number" && Number.isFinite(minDigits)) {
    picked.minimumIntegerDigits = Math.round(num(minDigits, 1, 20, 1));
  }
  const tags = (Array.isArray(locale) ? locale : [locale]).filter(
    (tag): tag is string => typeof tag === "string" && !hasLoneSurrogate(tag),
  );
  const chosen = tags.length > 0 ? tags : ["en-US"];
  return { locale: chosen, format: picked, memo: JSON.stringify([chosen, picked]) };
}

export function readNumber(value: number, { locale, format }: ReadingOptions): Reading {
  return attempt(() => cut(value, new Intl.NumberFormat(locale, format)), null) ?? cut(value, new Intl.NumberFormat("en-US"));
}

/** The locale's ten numerals in order, read off one number that holds each of them once. */
function numeralsOf(locale: string, numberingSystem: string): string[] {
  const all = new Intl.NumberFormat(locale, { numberingSystem, useGrouping: false }).formatToParts(1_234_567_890);
  // Spread by code point: some scripts keep their numerals outside the basic plane, two UTF-16 units each.
  const shown = all.flatMap(({ type, value }) => (type === "integer" ? [...value] : []));
  if (new Set(shown).size !== 10) return [..."0123456789"];
  return [shown[9]!, ...shown.slice(0, 9)];
}

/**
 * A column is named for its power of ten (p2 the hundreds, p-1 the tenths), so it keeps its name however the number
 * grows. A separator takes the name of the column before it, and leaves with it.
 */
function cut(value: number, formatter: Intl.NumberFormat): Reading {
  const { locale, numberingSystem } = formatter.resolvedOptions();
  const numerals = numeralsOf(locale, numberingSystem);
  const digitOf = new Map(numerals.map((numeral, digit) => [numeral, digit]));
  const parts = formatter.formatToParts(value);
  const dir = RTL.test(locale) ? "rtl" : "ltr";

  const wholes = parts.filter((part) => part.type === "integer").map((part) => [...part.value].length);
  let power = wholes.reduce((sum, length) => sum + length, 0);
  const used = new Set<string>();
  const pieces = parts.flatMap(({ type, value: text }): Piece[] => {
    if (type === "integer" || type === "fraction") {
      return [...text].map((numeral) => {
        power -= 1;
        return { key: `p${power}`, text: numeral, digit: digitOf.get(numeral) ?? null, core: true };
      });
    }
    const between = type === "group" || type === "decimal";
    let key = between ? `p${power}${text}` : `${type} ${text}`;
    while (used.has(key)) key += "+";
    used.add(key);
    // A sign carrying a left-to-right mark belongs with the digits even in a right-to-left locale.
    return [{ key, text, digit: null, core: between || dir === "ltr" || text.includes("\u200e") }];
  });
  return { value, text: parts.map((part) => part.value).join(""), pieces, numerals, dir };
}

/** The new pieces, with the old ones that are on their way out still standing in their old places. */
export function withLeaving(before: readonly Piece[], after: readonly Piece[]): Piece[] {
  const staying = new Set(after.map((piece) => piece.key));
  const merged = [...after];
  let at = 0;
  for (const piece of before) {
    if (staying.has(piece.key)) at = merged.findIndex((each) => each.key === piece.key) + 1;
    else merged.splice(at++, 0, piece);
  }
  return merged;
}

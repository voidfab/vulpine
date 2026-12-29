// Host options arrive untyped at run time. Everything here answers with a safe value or `undefined`, never a throw.
import { clamp } from "./clamp";

export function num(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" ? clamp(value, min, max, fallback) : fallback;
}

export const flag = (value: unknown, fallback: boolean): boolean => (typeof value === "boolean" ? value : fallback);

export function oneOf<T extends string>(value: unknown, choices: readonly T[]): T {
  return choices.find((choice) => choice === value) ?? choices[0]!;
}

const WORD = /^[a-z]+$/i;
const HEX = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;
const LENGTH = /^(?:\d+\.?\d*|\.\d+)(?:px|r?em|ex|r?lh|ch|%|d?v[wh]|vmin|vmax|cq[wh]|cm|mm|in|pt|pc)$/i;
const PLAIN_LENGTH = /^(?=.*[1-9])(?:\d+\.?\d*|\.\d+)(?:px|r?em|v[wh]|cm|mm|in|pt|pc)$/i;
const CSS_WIDE = /^(?:inherit|initial|unset|revert|none|auto|default)$/i;
const MATH = ["var", "calc", "min", "max", "clamp"];
const COLOR = ["rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color", "color-mix", "light-dark"];

/** One balanced CSS function call, built only from the named functions and harmless characters. */
function isCall(text: string, allowed: readonly string[]): boolean {
  if (!/^[a-z-]+\([\w\s.,%/+*()#-]*\)$/i.test(text) || text.includes("/*")) return false;
  for (const [, name] of text.matchAll(/([\w-]*)\(/g)) {
    if (name && !allowed.includes(name.toLowerCase())) return false;
  }
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    if (text[i] === ")") depth -= 1;
    if (depth === 0 && text[i] === ")" && i < text.length - 1) return false;
  }
  return depth === 0;
}

/** One CSS color. An unknown color word passes; the stylesheet then falls back to the inherited color. */
export function cssColor(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 256) return undefined;
  const text = value.trim();
  const ok = HEX.test(text) || (WORD.test(text) && !CSS_WIDE.test(text)) || isCall(text, [...COLOR, ...MATH]);
  return ok ? text : undefined;
}

/** One non-negative CSS length; a number is pixels. */
export function cssLength(value: unknown): string | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? `${clamp(value, 0, 10_000)}px` : undefined;
  if (typeof value !== "string" || value.length > 256) return undefined;
  const text = value.trim();
  return LENGTH.test(text) || isCall(text, MATH) ? text : undefined;
}

/** The distance for `perspective()`: a positive length that needs no surrounding context. */
export function cssDistance(value: unknown, fallback: string): string {
  if (typeof value === "number") return Number.isFinite(value) ? `${clamp(value, 100, 10_000)}px` : fallback;
  return typeof value === "string" && PLAIN_LENGTH.test(value.trim()) ? value.trim() : fallback;
}

export type Rgba = readonly [red: number, green: number, blue: number, alpha: number];

/** A hex or `rgb()` color as channels from 0 to 1. */
export function parseRgb(value: unknown): Rgba | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (HEX.test(text)) {
    const hex = text.length < 6 ? [...text.slice(1)].map((c) => c + c).join("") : text.slice(1);
    const at = (i: number) => (hex.length > i ? Number.parseInt(hex.slice(i, i + 2), 16) / 255 : 1);
    return [at(0), at(2), at(4), at(6)];
  }
  const body = /^rgba?\(([\d\s.,%/]+)\)$/i.exec(text)?.[1];
  const parts = body?.trim().split(/[\s,/]+/) ?? [];
  if (parts.length < 3 || parts.length > 4) return undefined;
  const channel = (part: string | undefined, whole: number) =>
    part === undefined ? 1 : clamp(part.endsWith("%") ? Number(part.slice(0, -1)) / 100 : Number(part) / whole, 0, 1, 1);
  return [channel(parts[0], 255), channel(parts[1], 255), channel(parts[2], 255), channel(parts[3], 1)];
}

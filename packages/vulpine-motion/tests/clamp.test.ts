import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { clamp, stepSpring } from "../src/clamp";

describe("clamp & stepSpring hardening", () => {
  test("clamp safely handles NaN, +/-Infinity, inverted bounds, and -0", () => {
    expect(clamp(Number.NaN, 0, 10, 5)).toBe(5);
    expect(clamp(Number.POSITIVE_INFINITY, 0, 10, 5)).toBe(5);
    expect(clamp(Number.NEGATIVE_INFINITY, 0, 10, 5)).toBe(5);
    expect(clamp(5, 10, 2)).toBe(5);
    expect(clamp(1, 10, 2)).toBe(2);
    expect(clamp(15, 10, 2)).toBe(10);
    expect(clamp(Number.NaN, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN)).toBe(0);
    expect(Object.is(clamp(-0, -1, 1), 0)).toBe(true);
  });

  test("stepSpring never returns NaN/Infinity/-0 for non-finite target, bad dt, or invalid omega/zeta", () => {
    for (const target of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const out = stepSpring(1, 2, target, 10, 0.8, 0.016);
      expect(Number.isFinite(out.pos)).toBe(true);
      expect(Number.isFinite(out.vel)).toBe(true);
    }
    expect(stepSpring(2, 1, 10, 10, 0.8, -5)).toEqual({ pos: 2, vel: 1 });
    expect(stepSpring(2, 1, 10, 10, 0.8, Number.NaN)).toEqual({ pos: 2, vel: 1 });
    expect(stepSpring(2, 1, 10, 0, 0.8, 0.016)).toEqual({ pos: 10, vel: 0 });
    expect(stepSpring(2, 1, 10, 10, -2, 0.5)).toEqual({ pos: 10, vel: 0 });
    const negZero = stepSpring(Number.NaN, 0, -0, 10, 0.8, 0.016);
    expect(Object.is(negZero.pos, 0)).toBe(true);
  });

  test("packages/vulpine-motion/src avoids raw Date.now() and performance.now()", () => {
    const scrub = (src: string) =>
      src.replace(/`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/.*$|\/\*[\s\S]*?\*\//gm, "");
    const re = /\b(?:Date|performance)\.now\s*\(/;
    expect(re.test(scrub('/* Date.now() */ const s = "performance.now()"; // Date.now()'))).toBe(false);
    expect(re.test(scrub("const href = 'https://a'; performance.now()"))).toBe(true);
    const srcRoot = resolve(import.meta.dir, "..", "src");
    const found: string[] = [];
    for (const rel of readdirSync(srcRoot, { recursive: true })) {
      if (typeof rel !== "string" || !/\.(ts|tsx)$/.test(rel) || /\.test\.(ts|tsx)$/.test(rel)) continue;
      if (re.test(scrub(readFileSync(join(srcRoot, rel), "utf8")))) found.push(rel);
    }
    expect(found).toEqual([]);
  });
});

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { grainPng, grainRows, readRows } from "../tools/grain";

const css = readFileSync(path.resolve(import.meta.dir, "../src/motion.css"), "utf8");

test("the grain in the stylesheet is the small tile tools/grain.ts makes", () => {
  const tiles = [...css.matchAll(/url\("data:image\/png;base64,([^"]+)"\)/g)];
  expect(tiles.length).toBe(1);
  const png = Buffer.from(tiles[0]![1]!, "base64");
  expect(png.length).toBeLessThan(3000);
  expect(readRows(png)).toEqual(grainRows());
  expect(readRows(grainPng())).toEqual(grainRows());
  expect(css).not.toMatch(/svg|feTurbulence/i);
});

import { describe, expect, test } from "bun:test";
import { createWander } from "../src/wander";

const STEP = 1 / 60;

function walk(seed: number, seconds: number) {
  const wander = createWander(seed);
  return Array.from({ length: Math.round(seconds / STEP) }, () => wander(STEP));
}

describe("the idle drift's path", () => {
  test("a seed always gives the same path, and another seed another", () => {
    expect(walk(3, 20)).toEqual(walk(3, 20));
    expect(walk(3, 20)).not.toEqual(walk(4, 20));
  });

  test("it stays inside the card, keeps moving, and never changes speed abruptly", () => {
    for (let seed = 0; seed < 40; seed += 1) {
      const path = walk(seed, 120);
      const speeds = path.slice(1).map((to, i) => ({ x: (to.x - path[i]!.x) / STEP, y: (to.y - path[i]!.y) / STEP }));
      const jolts = speeds.slice(1).map((speed, i) => Math.hypot(speed.x - speeds[i]!.x, speed.y - speeds[i]!.y));
      const places = path.flatMap(({ x, y }) => [x, y]);
      expect(Math.min(...places)).toBeGreaterThan(0.02);
      expect(Math.max(...places)).toBeLessThan(0.98);
      expect(Math.max(...jolts)).toBeLessThan(0.01);
      const farthest = (axis: "x" | "y") => Math.max(...path.map((p) => p[axis])) - Math.min(...path.map((p) => p[axis]));
      expect(farthest("x")).toBeGreaterThan(0.4);
      expect(farthest("y")).toBeGreaterThan(0.4);
    }
  });

  test("one long step lands where many short ones do", () => {
    const wander = createWander(7);
    const far = wander(100);
    const near = walk(7, 100).at(-1)!;
    expect(far.x).toBeCloseTo(near.x, 6);
    expect(far.y).toBeCloseTo(near.y, 6);
  });
});

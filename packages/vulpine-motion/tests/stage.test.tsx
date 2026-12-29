import { afterEach, describe, expect, test } from "bun:test";
import { Spotlight, Threads } from "../src/index";
import { Browser } from "./browser";

let page: Browser;
afterEach(() => page?.close());

describe("the host's ref", () => {
  test("a cleanup returned by a ref callback runs instead of a call with null", async () => {
    page = new Browser();
    for (const Effect of [Spotlight, Threads]) {
      const calls: string[] = [];
      const ref = (node: HTMLDivElement | null) => {
        calls.push(node ? "attach" : "null");
        return () => void calls.push("cleanup");
      };
      const { unmount } = await page.mount(<Effect ref={ref} />);
      expect(calls).toEqual(["attach"]);
      unmount();
      expect(calls).toEqual(["attach", "cleanup"]);
    }
  });

  test("a callback without a cleanup is called with null, an object is emptied, and a new ref takes over", async () => {
    page = new Browser();
    const calls: string[] = [];
    const box: { current: HTMLDivElement | null } = { current: null };
    const { render, unmount } = await page.mount(<Spotlight ref={(node) => void calls.push(node ? "attach" : "null")} />);
    render(<Spotlight ref={box} />);
    expect(calls).toEqual(["attach", "null"]);
    expect(box.current?.className).toBe("vlp-spot");
    page.see(1);
    page.pointer(window, "pointermove", 150, 150);
    expect(page.waiting).toBe(1);
    unmount();
    expect(box.current).toBeNull();
    expect(page.errors).toEqual([]);
  });
});

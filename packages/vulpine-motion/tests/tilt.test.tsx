import { afterEach, describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { Tilt } from "../src/index";
import { BAD_NUMBERS, Browser, focusRing, loose, REDUCE } from "./browser";

let page: Browser;
afterEach(() => page?.close());

const card = (
  <Tilt>
    <button type="button">Open</button>
  </Tilt>
);
const plane = (root: Element) => root.querySelector<HTMLElement>(".vlp-tilt-plane")!;
const angle = (root: Element, axis: "X" | "Y") =>
  Number(new RegExp(`rotate${axis}\\((-?[\\d.e-]+)deg\\)`).exec(plane(root).style.transform)?.[1] ?? 0);
const flat = (root: Element) => plane(root).style.transform === "" && !root.hasAttribute("data-active");

async function shown(node = card, without: ConstructorParameters<typeof Browser>[0] = []) {
  page = new Browser(without);
  const mounted = await page.mount(node);
  page.see(1);
  return mounted;
}

describe("Tilt", () => {
  test("the server renders the children, flat", () => {
    const html = renderToString(card);
    expect(html).toContain('<button type="button">Open</button>');
    expect(html).not.toContain("rotate");
    expect(html).toContain('aria-hidden="true"');
  });

  test("the side under the pointer dips away, within the greatest lean, and level at the center", async () => {
    const { first } = await shown(<Tilt lean={8}>x</Tilt>);
    expect(page.frames).toBe(0);
    page.pointer(first, "pointermove", 300, 100);
    page.tick(200);
    expect(angle(first, "Y")).toBeGreaterThan(4);
    expect(angle(first, "X")).toBeGreaterThan(4);
    expect(Math.hypot(angle(first, "X"), angle(first, "Y"))).toBeLessThanOrEqual(8.001);
    expect(first.hasAttribute("data-active")).toBe(true);
    expect(page.waiting).toBe(0);
    page.pointer(first, "pointermove", 200, 150);
    page.tick(200);
    expect(Math.abs(angle(first, "X")) + Math.abs(angle(first, "Y"))).toBeLessThan(0.05);
  });

  test("it settles in about half a second and returns to a bare, flat card", async () => {
    const { first } = await shown();
    page.pointer(first, "pointermove", 290, 110);
    expect(page.tick(300)).toBeLessThan(60);
    for (const end of ["pointerleave", "pointercancel"]) {
      page.pointer(first, "pointermove", 290, 110);
      page.tick(5);
      page.pointer(first, end, 0, 0);
      page.tick(300);
      expect(flat(first)).toBe(true);
      expect(page.waiting).toBe(0);
    }
  });

  test("touch does nothing", async () => {
    const { first } = await shown();
    page.pointer(first, "pointermove", 290, 110, "touch");
    expect(page.frames).toBe(0);
    expect(flat(first)).toBe(true);
  });

  test("keyboard focus lifts without leaning, and moving inside does not drop it", async () => {
    const { first } = await shown(
      <Tilt>
        <a href="#a">a</a>
        <a href="#b">b</a>
      </Tilt>,
    );
    const [a, b] = [...first.querySelectorAll("a")];
    focusRing(a!, true);
    focusRing(b!, true);
    page.send(a!, "focusin");
    page.tick(200);
    expect(first.hasAttribute("data-active")).toBe(true);
    expect(angle(first, "X")).toBe(0);
    page.send(a!, "focusout", { relatedTarget: b });
    page.send(b!, "focusin");
    page.tick(200);
    expect(first.hasAttribute("data-active")).toBe(true);
    page.send(b!, "focusout", { relatedTarget: null });
    page.tick(200);
    expect(flat(first)).toBe(true);
    focusRing(a!, false);
    page.send(a!, "focusin");
    expect(page.waiting).toBe(0);
  });

  test("a tap inside a focused card ends the keyboard lift; a mouse still over it keeps its lean", async () => {
    const { first } = await shown(
      <Tilt>
        <a href="#a">a</a>
        <button type="button">b</button>
      </Tilt>,
    );
    const link = first.querySelector("a")!;
    const button = first.querySelector("button")!;
    focusRing(link, true);
    focusRing(button, false);
    page.send(link, "focusin");
    page.tick(200);
    expect(flat(first)).toBe(false);
    page.send(link, "focusout", { relatedTarget: button });
    page.send(button, "focusin");
    page.tick(200);
    expect(flat(first)).toBe(true);

    page.send(link, "focusin");
    page.pointer(first, "pointermove", 290, 110);
    page.send(link, "focusout", { relatedTarget: button });
    page.send(button, "focusin");
    page.send(button, "focusout", { relatedTarget: null });
    page.tick(200);
    expect(angle(first, "Y")).toBeGreaterThan(3);
    page.pointer(first, "pointerleave", 0, 0);
    page.tick(200);
    expect(flat(first)).toBe(true);
  });

  test("Reduce Motion is flat and still, and a live flip snaps flat", async () => {
    const { first } = await shown();
    page.pointer(first, "pointermove", 290, 110);
    page.tick(5);
    expect(flat(first)).toBe(false);
    page.setMedia(REDUCE, true);
    expect(flat(first)).toBe(true);
    expect(page.waiting).toBe(0);
    const frames = page.frames;
    page.pointer(first, "pointermove", 290, 110);
    focusRing(first.querySelector("button")!, true);
    page.send(first.querySelector("button")!, "focusin");
    expect(page.frames).toBe(frames);
    expect(flat(first)).toBe(true);
  });

  test("off screen and in a hidden tab it stops", async () => {
    const { first } = await shown();
    page.pointer(first, "pointermove", 290, 110);
    page.tick(3);
    page.see(0);
    expect(page.waiting).toBe(0);
    page.see(1);
    page.pointer(first, "pointermove", 290, 110);
    page.tick(3);
    page.hideTab(true);
    expect(page.waiting).toBe(0);
  });

  test("odd input: no coordinates count as the center, bad options take defaults or limits", async () => {
    const { first, render } = await shown();
    page.pointer(first, "pointermove", Number.NaN, undefined);
    page.tick(200);
    expect(angle(first, "Y")).toBe(0);
    for (const bad of BAD_NUMBERS) {
      const n = loose<number>(bad);
      render(
        <Tilt lean={n} lift={n} heaviness={n} glare={n} shadow={n} perspective={n} glareColor="url(x)">
          x
        </Tilt>,
      );
      page.pointer(first, "pointermove", 300, 200);
      page.tick(20);
      expect(first.outerHTML).not.toMatch(/NaN|Infinity|url\(|1e\+/);
      expect(Math.hypot(angle(first, "X"), angle(first, "Y"))).toBeLessThanOrEqual(24.001);
    }
    page.resize({ width: 0, height: 0 });
    page.pointer(first, "pointermove", 100, 100);
    page.tick(200);
    expect(first.outerHTML).not.toContain("NaN");
  });

  test("missing observers and frames never throw", async () => {
    const { first } = await shown(card, ["IntersectionObserver", "requestAnimationFrame", "matchMedia"]);
    page.pointer(first, "pointermove", 290, 110);
    expect(angle(first, "Y")).toBeGreaterThan(0);
    page.pointer(first, "pointerleave", 0, 0);
    expect(flat(first)).toBe(true);
    expect(page.errors).toEqual([]);
  });

  test("unmounting mid-lean and mounting twice leave nothing behind", async () => {
    page = new Browser();
    for (const strict of [false, true]) {
      const mounted = await page.mount(card, strict);
      page.see(1);
      page.pointer(mounted.first, "pointermove", 290, 110);
      page.tick(2);
      expect(page.waiting).toBe(1);
      mounted.unmount();
      expect(page.leftovers).toBe(0);
    }
    expect(page.errors).toEqual([]);
  });
});

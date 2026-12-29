import { afterEach, describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { Spotlight } from "../src/index";
import { BAD_NUMBERS, Browser, focusRing, loose, REDUCE } from "./browser";

let page: Browser;
afterEach(() => page?.close());

const card = (
  <Spotlight id="card" aria-label="Card">
    <button type="button">Go</button>
  </Spotlight>
);
const light = (root: Element) => root.querySelector<HTMLElement>(".vlp-spot-lights")!;
const read = (root: Element, name: string) => Number.parseFloat(light(root).style.getPropertyValue(name)) || 0;
const glow = (root: Element) => (light(root).hasAttribute("data-lit") ? read(root, "--vlp-glow") : 0);
const at = (root: Element) => [read(root, "--vlp-x"), read(root, "--vlp-y")];

async function shown(node = card, without: ConstructorParameters<typeof Browser>[0] = []) {
  page = new Browser(without);
  const mounted = await page.mount(node);
  page.see(1);
  return mounted;
}

describe("Spotlight", () => {
  test("the server renders the card, its attributes and its content, with no light", () => {
    const html = renderToString(card);
    expect(html).toContain('id="card"');
    expect(html).toContain('aria-label="Card"');
    expect(html).toContain('<button type="button">Go</button>');
    expect(html).not.toContain("data-lit");
    expect(html).not.toContain("vlp-spot-grain");
  });

  test("a rejected light color falls back; a host variable passes", () => {
    expect(renderToString(<Spotlight light="red;background:url(//x)" />)).not.toContain("url(");
    expect(renderToString(<Spotlight light="red, blue" />)).not.toContain("blue");
    expect(renderToString(<Spotlight light="var(--brand)" />)).toContain("--vlp-spot-color:var(--brand)");
  });

  test("the light strengthens as the pointer nears and starts where the pointer is", async () => {
    const { first } = await shown();
    page.pointer(window, "pointermove", 900, 700);
    expect(page.frames).toBe(0);
    page.pointer(window, "pointermove", 150, 60);
    page.tick(1);
    expect(at(first)).toEqual([50, -40]);
    page.tick(300);
    const near = glow(first);
    expect(near).toBeGreaterThan(0);
    page.pointer(window, "pointermove", 150, 85);
    page.tick(300);
    expect(glow(first)).toBeGreaterThan(near);
    page.pointer(window, "pointermove", 150, 150);
    page.tick(300);
    expect(glow(first)).toBe(1);
    expect(page.waiting).toBe(0);
  });

  test("it follows with a lag, and fades out slower than it came in", async () => {
    const { first } = await shown();
    page.pointer(window, "pointermove", 120, 120);
    const rise = page.tick(300);
    page.pointer(window, "pointermove", 280, 180);
    page.tick(1);
    expect(at(first)[0]).toBeGreaterThan(20);
    expect(at(first)[0]).toBeLessThan(180);
    page.tick(300);
    expect(at(first)[0]).toBeCloseTo(180, 0);
    page.send(document.documentElement, "pointerleave");
    expect(page.tick(600)).toBeGreaterThan(rise);
    expect(glow(first)).toBe(0);
    page.pointer(window, "pointermove", 150, 150);
    page.tick(300);
    page.send(window, "blur");
    page.tick(600);
    expect(glow(first)).toBe(0);
  });

  test("the light stays under a still pointer while the page scrolls", async () => {
    const { first } = await shown();
    page.pointer(window, "pointermove", 200, 150);
    page.tick(300);
    page.box = { ...page.box, top: 80 };
    page.send(window, "scroll");
    page.tick(1);
    expect(at(first)).toEqual([100, 70]);
  });

  test("a card scrolled away from under the pointer fades where the pointer left it", async () => {
    const { first } = await shown();
    page.pointer(window, "pointermove", 200, 150);
    page.tick(300);
    page.box = { ...page.box, top: 400 };
    page.send(window, "scroll");
    page.tick(5);
    expect(glow(first)).toBeGreaterThan(0);
    expect(at(first)).toEqual([100, -250]);
  });

  test("scrolling leaves the light on a keyboard-focused element, wherever the mouse rests", async () => {
    const { first } = await shown();
    page.pointer(window, "pointermove", 280, 190);
    page.tick(300);
    const button = first.querySelector("button")!;
    focusRing(button, true);
    page.send(button, "focusin");
    page.tick(300);
    expect(at(first)).toEqual([100, 50]);
    page.box = { ...page.box, top: 60 };
    page.send(window, "scroll");
    page.pointer(window, "pointermove", 280, 190);
    for (let i = 0; i < 30; i += 1) {
      page.tick(1);
      expect(at(first)).toEqual([100, 50]);
    }
    page.pointer(window, "pointermove", 281, 150);
    page.tick(300);
    expect(at(first)[0]).toBeCloseTo(181, 0);
  });

  test("a press swells and relaxes; it can be turned off", async () => {
    const { first, render } = await shown();
    page.pointer(window, "pointermove", 200, 150);
    page.tick(300);
    page.pointer(window, "pointerdown", 200, 150);
    page.tick(20);
    expect(read(first, "--vlp-swell")).toBeGreaterThan(0.8);
    page.pointer(window, "pointerup", 200, 150);
    page.tick(300);
    expect(read(first, "--vlp-swell")).toBe(0);
    render(<Spotlight swell={false} />);
    page.pointer(window, "pointerdown", 200, 150);
    page.tick(20);
    expect(read(first, "--vlp-swell")).toBe(0);
  });

  test("touch lights at the finger and fades when it lifts or the browser takes over", async () => {
    const { first } = await shown();
    for (const end of ["pointerup", "pointercancel"]) {
      page.pointer(window, "pointerdown", 180, 140, "touch");
      page.tick(100);
      expect(glow(first)).toBe(1);
      page.pointer(window, end, 180, 140, "touch");
      page.tick(600);
      expect(glow(first)).toBe(0);
    }
  });

  test("keyboard focus lights the focused element; a mouse focus does not", async () => {
    const { first } = await shown();
    const button = first.querySelector("button")!;
    focusRing(button, false);
    page.send(button, "focusin");
    expect(page.frames).toBe(0);
    focusRing(button, true);
    page.send(button, "focusin");
    page.tick(300);
    expect(glow(first)).toBe(1);
    expect(at(first)).toEqual([100, 50]);
    page.send(button, "focusout", { relatedTarget: null });
    page.tick(600);
    expect(glow(first)).toBe(0);
  });

  test("Reduce Motion: placed and switched directly, no swell, no drift, no frames", async () => {
    page = new Browser();
    page.media.set(REDUCE, true);
    const { first } = await page.mount(<Spotlight drift />);
    page.see(1);
    expect(glow(first)).toBe(0);
    page.pointer(window, "pointermove", 150, 150);
    expect(glow(first)).toBe(1);
    page.pointer(window, "pointermove", 250, 150);
    page.pointer(window, "pointerdown", 250, 150);
    expect(at(first)).toEqual([150, 50]);
    expect(read(first, "--vlp-swell")).toBe(0);
    page.pointer(window, "pointermove", 900, 700);
    expect(glow(first)).toBe(0);
    expect(page.frames).toBe(0);
    page.setMedia(REDUCE, false);
    expect(page.waiting).toBe(1);
    page.tick(5);
    page.setMedia(REDUCE, true);
    expect(page.waiting).toBe(0);
    expect(glow(first)).toBe(0);
  });

  test("the idle drift wanders smoothly, only while visible, and resumes without a jump", async () => {
    const { first } = await shown(<Spotlight drift />);
    page.tick(120);
    expect(glow(first)).toBeGreaterThan(0);
    expect(glow(first)).toBeLessThan(0.7);
    expect(page.waiting).toBe(1);
    let last = at(first);
    for (let i = 0; i < 100; i += 1) {
      page.tick(1);
      const next = at(first);
      expect(Math.hypot(next[0]! - last[0]!, next[1]! - last[1]!)).toBeLessThan(4);
      last = next;
    }
    page.hideTab(true);
    expect(page.waiting).toBe(0);
    page.hideTab(false);
    page.tick(1, 90_000);
    const back = at(first);
    page.tick(1, 90_000);
    expect(Math.hypot(back[0]! - last[0]!, back[1]! - last[1]!)).toBeLessThan(8);
    expect(Math.hypot(at(first)[0]! - back[0]!, at(first)[1]! - back[1]!)).toBeLessThan(8);
  });

  test("the drift hands over to an approaching pointer, and back, without going dark or jumping", async () => {
    for (const lag of [0, 0.25]) {
      const { first } = await shown(<Spotlight drift lag={lag} />);
      page.tick(200);
      const idle = glow(first);
      let last = at(first);
      const step = () => {
        page.tick(1);
        expect(glow(first)).toBeGreaterThan(idle * 0.95);
        const next = at(first);
        expect(Math.hypot(next[0]! - last[0]!, next[1]! - last[1]!)).toBeLessThan(25);
        last = next;
      };
      for (let y = 5; y <= 150; y += 1) {
        page.pointer(window, "pointermove", 130, y);
        step();
      }
      page.tick(300);
      expect(glow(first)).toBe(1);
      expect(at(first)[0]).toBeCloseTo(30, 0);
      expect(at(first)[1]).toBeCloseTo(50, 0);
      last = at(first);
      page.send(document.documentElement, "pointerleave");
      for (let i = 0; i < 200; i += 1) step();
      expect(glow(first)).toBeCloseTo(idle, 1);
      await page.close();
    }
  });

  test("off screen it does no work", async () => {
    const { first } = await shown();
    page.pointer(window, "pointermove", 150, 150);
    page.tick(3);
    page.see(0);
    expect(page.waiting).toBe(0);
    const frames = page.frames;
    page.pointer(window, "pointermove", 160, 150);
    expect(page.frames).toBe(frames);
    expect(glow(first)).toBe(0);
  });

  test("odd events and options are ignored or limited", async () => {
    const { first, render } = await shown();
    page.pointer(window, "pointermove", Number.NaN, 10);
    page.pointer(window, "pointermove", undefined, undefined);
    expect(page.frames).toBe(0);
    for (const bad of BAD_NUMBERS) {
      const n = loose<number>(bad);
      render(<Spotlight strength={n} size={n} softness={n} rim={n} reach={n} lag={n} grain={n} shape={loose("star")} theme={loose("sepia")} />);
      page.pointer(window, "pointermove", 150, 150);
      page.tick(10);
      expect(first.outerHTML).not.toMatch(/NaN|Infinity|1e\+|star|sepia/);
    }
    page.resize({ width: 0, height: 0 });
    page.pointer(window, "pointermove", 100, 100);
    page.tick(10);
    expect(first.outerHTML).not.toContain("NaN");
  });

  test("missing browser features never throw", async () => {
    const { first } = await shown(card, ["IntersectionObserver", "requestAnimationFrame", "matchMedia"]);
    page.pointer(window, "pointermove", 150, 150);
    expect(glow(first)).toBe(1);
    expect(page.errors).toEqual([]);
  });

  test("host handlers and refs still work", async () => {
    page = new Browser();
    const seen: string[] = [];
    const ref: { current: HTMLDivElement | null } = { current: null };
    const { first } = await page.mount(<Spotlight ref={ref} onClick={() => seen.push("click")} />);
    page.send(first, "click");
    expect(seen).toEqual(["click"]);
    expect(ref.current).toBe(loose(first));
  });

  test("unmounting mid-fade and mounting twice leave nothing behind", async () => {
    page = new Browser();
    for (const strict of [false, true]) {
      const mounted = await page.mount(<Spotlight drift />, strict);
      page.see(1);
      page.pointer(window, "pointermove", 150, 150);
      page.tick(2);
      expect(page.waiting).toBe(1);
      mounted.unmount();
      expect(page.leftovers).toBe(0);
    }
    expect(page.errors).toEqual([]);
  });
});

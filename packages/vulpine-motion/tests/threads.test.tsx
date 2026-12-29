import { afterEach, describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { Threads } from "../src/index";
import { BAD_NUMBERS, Browser, DARK, loose, REDUCE } from "./browser";

let page: Browser;
afterEach(() => page?.close());

function fakeGl(options: { broken?: boolean } = {}) {
  const uniforms = new Map<string, unknown[]>();
  const log = { draws: 0, live: 0, lost: 0, uniforms, viewport: [0, 0] };
  const calls: Record<string, (...args: unknown[]) => unknown> = {
    getShaderParameter: () => !options.broken,
    getProgramParameter: () => !options.broken,
    getParameter: () => 8192,
    getUniformLocation: (_program, name) => name,
    getAttribLocation: () => 0,
    isContextLost: () => false,
    getExtension: () => ({ loseContext: () => (log.lost += 1) }),
    drawArrays: () => (log.draws += 1),
    viewport: (_x, _y, w, h) => (log.viewport = [Number(w), Number(h)]),
  };
  const gl = new Proxy(
    {},
    {
      get(_target, key) {
        const name = String(key);
        if (calls[name]) return calls[name];
        if (/^[A-Z_\d]+$/.test(name)) return name.length;
        if (name.startsWith("create")) return () => ((log.live += 1), {});
        if (name.startsWith("delete")) return () => (log.live -= 1);
        if (name.startsWith("uniform")) return (at: string, ...values: unknown[]) => void uniforms.set(at, values.flat());
        return () => undefined;
      },
    },
  );
  return { gl, log };
}

const state = (root: Element) => root.getAttribute("data-state");

async function shown(node = <Threads />, fake = fakeGl(), without: ConstructorParameters<typeof Browser>[0] = []) {
  page = new Browser(without);
  page.gl = fake.gl;
  const mounted = await page.mount(node);
  page.see(1);
  return { ...mounted, log: fake.log };
}

describe("Threads", () => {
  test("the server renders an empty, hidden box in the unavailable state, so a host fallback shows", () => {
    const html = renderToString(<Threads id="bg" />);
    expect(html).toContain('id="bg"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('data-state="unavailable"');
  });

  test("it drifts while visible and allowed, and stops for pause, zero speed, off screen and hidden tabs", async () => {
    const { first, render, log } = await shown();
    expect(state(first)).toBe("drawing");
    page.tick(5);
    expect(log.draws).toBeGreaterThanOrEqual(5);
    render(<Threads paused />);
    page.tick(3);
    expect(page.waiting).toBe(0);
    render(<Threads />);
    expect(page.waiting).toBe(1);
    render(<Threads speed={0} />);
    page.tick(3);
    expect(page.waiting).toBe(0);
    render(<Threads />);
    page.see(0);
    expect(page.waiting).toBe(0);
    page.see(1);
    expect(page.waiting).toBe(1);
    page.hideTab(true);
    expect(page.waiting).toBe(0);
  });

  test("a long stall moves the waves no further than one ordinary step", async () => {
    const { log } = await shown();
    const phase = () => Number(log.uniforms.get("u_phase")![0]);
    page.tick(3);
    const before = phase();
    page.tick(1, 120_000);
    expect(Math.abs(phase() - before)).toBeLessThan(0.1);
  });

  test("Reduce Motion: exactly one picture, pointer ignored, redrawn for size, options and color scheme", async () => {
    page = new Browser();
    page.media.set(REDUCE, true);
    const { gl, log } = fakeGl();
    page.gl = gl;
    document.documentElement.style.setProperty("--ink", "rgb(10, 20, 30)");
    const { first, render } = await page.mount(<Threads color="var(--ink)" sway parting={1} />);
    page.see(1);
    expect(log.draws).toBe(1);
    page.pointer(window, "pointermove", 150, 150);
    page.resize({});
    render(<Threads color="var(--ink)" sway parting={1} />);
    expect(log.draws).toBe(1);
    page.resize({ width: 400 });
    expect(log.draws).toBe(2);
    render(<Threads color="var(--ink)" sway parting={1} wave={0.1} />);
    expect(log.draws).toBe(3);
    document.documentElement.style.setProperty("--ink", "rgb(200, 210, 220)");
    page.setMedia(DARK, true);
    expect(log.draws).toBe(4);
    expect(page.frames).toBe(0);
    page.setMedia(REDUCE, false);
    page.tick(3);
    expect(page.waiting).toBe(1);
    page.setMedia(REDUCE, true);
    expect(page.waiting).toBe(0);
    expect(state(first)).toBe("drawing");
  });

  test("paused, the pointer still eases the lines, then stops", async () => {
    const { log } = await shown(<Threads paused parting={1} />);
    expect(page.waiting).toBe(0);
    page.pointer(window, "pointermove", 200, 150);
    page.tick(10);
    expect(Number(log.uniforms.get("u_part")![2])).toBeGreaterThan(0);
    page.tick(600);
    expect(page.waiting).toBe(0);
    page.pointer(window, "pointermove", 900, 700);
    page.tick(900);
    expect(Number(log.uniforms.get("u_part")![2])).toBe(0);
    expect(page.waiting).toBe(0);
  });

  test("with sway and parting off nothing listens to the pointer", async () => {
    const { render } = await shown(<Threads paused />);
    const quiet = page.listeners;
    page.pointer(window, "pointermove", 200, 150);
    expect(page.frames).toBe(0);
    render(<Threads paused sway />);
    expect(page.listeners).toBeGreaterThan(quiet);
    render(<Threads paused />);
    expect(page.listeners).toBe(quiet);
  });

  test("no usable GPU: unavailable, no throw, no retry", async () => {
    const throwing = () => {
      throw new Error("blocked");
    };
    for (const gl of [null, throwing, fakeGl({ broken: true }).gl]) {
      page = new Browser();
      page.gl = gl;
      const { first } = await page.mount(<Threads />);
      page.see(1);
      expect(state(first)).toBe("unavailable");
      expect(page.frames).toBe(0);
      expect(page.errors).toEqual([]);
      await page.close();
    }
  });

  test("a lost context stops; a restored one draws again with current options", async () => {
    const { first, render, log } = await shown();
    const canvas = first.querySelector("canvas")!;
    const event = page.send(canvas, "webglcontextlost");
    expect(event.defaultPrevented).toBe(true);
    expect(state(first)).toBe("unavailable");
    expect(page.waiting).toBe(0);
    render(<Threads color={[255, 0, 0]} />);
    page.send(canvas, "webglcontextrestored");
    expect(state(first)).toBe("drawing");
    page.tick(1);
    expect(log.uniforms.get("u_near")).toEqual([1, 0, 0, 1]);
  });

  test("sizes: zero and back, and a huge box stays within a memory limit", async () => {
    const { log } = await shown(<Threads paused />);
    const draws = log.draws;
    page.resize({ width: 0, height: 0 });
    expect(log.draws).toBe(draws);
    page.resize({ width: 30_000, height: 20_000 });
    expect(log.draws).toBe(draws + 1);
    expect(log.viewport[0]! * log.viewport[1]!).toBeLessThanOrEqual(8.5e6);
    expect(log.viewport[0]).toBeGreaterThan(0);
  });

  test("colors: channels are limited, bad values are white, the far side defaults to the near", async () => {
    const { log, render } = await shown(<Threads paused color="#ff8000" />);
    expect(log.uniforms.get("u_near")).toEqual([1, 128 / 255, 0, 1]);
    expect(log.uniforms.get("u_far")).toEqual([1, 128 / 255, 0, 1]);
    render(<Threads paused color={[-5, 999, 51]} farColor="#000" />);
    expect(log.uniforms.get("u_near")).toEqual([0, 1, 0.2, 1]);
    expect(log.uniforms.get("u_far")).toEqual([0, 0, 0, 1]);
    for (const bad of ["url(x)", "red;", "", 5, {}, [1], [Number.NaN, Infinity, "x"]]) {
      render(<Threads paused color={loose<string>(bad)} />);
      expect(log.uniforms.get("u_near")).toEqual([1, 1, 1, 1]);
    }
  });

  test("odd options never put a non-finite number on the GPU", async () => {
    const { log, render } = await shown();
    for (const bad of BAD_NUMBERS) {
      const n = loose<number>(bad);
      render(
        <Threads
          count={n} weight={n} softness={n} wave={n} spread={n} frequency={n} speed={n} loosenAt={n} loosenSpread={n}
          slant={n} seed={n} thinning={n} brightness={n} edgeFade={n} opacity={n} parting={n}
        />,
      );
      page.tick(2);
      for (const [name, values] of log.uniforms) {
        for (const value of values) expect(Number.isFinite(value), name).toBe(true);
      }
    }
    expect(page.errors).toEqual([]);
  });

  test("an attribute written on the page redraws only when a color comes out different", async () => {
    page = new Browser();
    const { gl, log } = fakeGl();
    page.gl = gl;
    document.documentElement.style.setProperty("--ink", "rgb(255, 0, 0)");
    await page.mount(<Threads paused color="var(--ink)" farColor="#fff" />);
    page.see(1);
    const draws = log.draws;
    for (const el of [document.documentElement, document.body]) {
      el.setAttribute("data-scrolled", "1");
      await page.flush();
    }
    page.setMedia(DARK, true);
    expect(log.draws).toBe(draws);
    expect(page.frames).toBe(0);
    document.documentElement.style.setProperty("--ink", "rgb(0, 0, 255)");
    await page.flush();
    expect(log.draws).toBe(draws + 1);
    expect(log.uniforms.get("u_near")).toEqual([0, 0, 1, 1]);
  });

  test("the same seed starts the same; another seed does not", async () => {
    const start = async (seed: number) => {
      const { log } = await shown(<Threads paused seed={seed} />);
      const phases = log.uniforms.get("u_phase");
      await page.close();
      return phases;
    };
    expect(await start(3)).toEqual(await start(3));
    expect(await start(3)).not.toEqual(await start(4));
  });

  test("without observers it draws at the first size", async () => {
    const { log } = await shown(<Threads paused />, fakeGl(), ["IntersectionObserver", "ResizeObserver", "matchMedia"]);
    expect(log.draws).toBeGreaterThan(0);
    expect(page.errors).toEqual([]);
  });

  test("unmounting mid-drift and mounting twice free every resource", async () => {
    page = new Browser();
    const { gl, log } = fakeGl();
    page.gl = gl;
    for (const strict of [false, true]) {
      const mounted = await page.mount(<Threads sway parting={1} />, strict);
      page.see(1);
      page.tick(2);
      expect(page.waiting).toBe(1);
      mounted.unmount();
      expect(page.leftovers).toBe(0);
      expect(log.live).toBe(0);
    }
    expect(log.lost).toBeGreaterThan(0);
    expect(page.errors).toEqual([]);
  });
});

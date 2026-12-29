import { Window } from "happy-dom";
import { act, createElement, StrictMode, type ReactNode } from "react";

export const REDUCE = "(prefers-reduced-motion: reduce)";
export const DARK = "(prefers-color-scheme: dark)";

type Box = { left: number; top: number; width: number; height: number };
type Watch = { targets: Set<Element>; fire(entry: object): void };
type Without = "IntersectionObserver" | "ResizeObserver" | "matchMedia" | "requestAnimationFrame";

export type Mounted = { host: HTMLElement; first: HTMLElement; render(node: ReactNode): void; unmount(): void };

export function loose<T>(value: unknown): T {
  return value as T;
}

export class Browser {
  readonly window = new Window({ url: "https://motion.example/", width: 1200, height: 800 });
  readonly errors: unknown[] = [];
  frames = 0;
  media = new Map<string, boolean>();
  listeners = 0;
  box: Box = { left: 100, top: 100, width: 200, height: 100 };
  gl: unknown = null;
  private now = 1000;
  private nextId = 1;
  private queue = new Map<number, FrameRequestCallback>();
  private sight = new Set<Watch>();
  private sizes = new Set<Watch>();
  private mediaWatch = new Set<{ query: string; notify: () => void }>();
  private saved = new Map<string, PropertyDescriptor | undefined>();
  private roots: Mounted[] = [];
  private pageHidden = false;

  constructor(without: Without[] = []) {
    const win = this.window;
    this.put("window", win);
    for (const name of ["document", "navigator", "HTMLElement", "Element", "Node", "Event", "MutationObserver"]) {
      this.put(name, Reflect.get(win, name));
    }
    this.put("getComputedStyle", win.getComputedStyle.bind(win));
    this.put("IS_REACT_ACT_ENVIRONMENT", true);
    this.global("requestAnimationFrame", (run: FrameRequestCallback) => {
      this.frames += 1;
      this.queue.set(this.nextId, run);
      return this.nextId++;
    });
    this.global("cancelAnimationFrame", (id: number) => void this.queue.delete(id));
    this.global("IntersectionObserver", this.observer(this.sight));
    this.global("ResizeObserver", this.observer(this.sizes));
    this.global("matchMedia", (query: string) => this.query(query));
    for (const name of without) this.global(name, undefined);
    Object.defineProperty(win.document, "visibilityState", { get: () => (this.pageHidden ? "hidden" : "visible") });
    for (const target of [win, win.document, win.document.documentElement]) this.count(target);
    win.addEventListener("error", (event) => this.errors.push(event));
    this.listeners = 0;
    Reflect.set(win.HTMLElement.prototype, "getBoundingClientRect", () => {
      const { left, top, width, height } = this.box;
      return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
    });
    for (const [name, side] of [["offsetWidth", "width"], ["offsetHeight", "height"], ["clientWidth", "width"], ["clientHeight", "height"]] as const) {
      Object.defineProperty(win.HTMLElement.prototype, name, { configurable: true, get: () => this.box[side] });
    }
    Reflect.set(win.HTMLCanvasElement.prototype, "getContext", (kind: string) => {
      if (kind === "2d") return null;
      return typeof this.gl === "function" ? this.gl() : this.gl;
    });
  }

  private put(name: string, value: unknown): void {
    if (!this.saved.has(name)) this.saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }

  private global(name: string, value: unknown): void {
    this.put(name, value);
    Object.defineProperty(this.window, name, { value, configurable: true, writable: true });
  }

  private count(target: object): void {
    for (const [name, step] of [["addEventListener", 1], ["removeEventListener", -1]] as const) {
      const real = Reflect.get(target, name);
      Reflect.set(target, name, (...args: unknown[]) => {
        this.listeners += step;
        return Reflect.apply(real, target, args);
      });
    }
  }

  private observer(all: Set<Watch>) {
    return class {
      private readonly me: Watch;
      constructor(report: (entries: object[]) => void) {
        this.me = { targets: new Set(), fire: (entry) => report([entry]) };
      }
      observe(target: Element) {
        this.me.targets.add(target);
        all.add(this.me);
      }
      unobserve(target: Element) {
        this.me.targets.delete(target);
      }
      disconnect() {
        all.delete(this.me);
      }
    };
  }

  private query(query: string) {
    const rows = this.mediaWatch;
    const matches = () => this.media.get(query) === true;
    const mine = new Map<() => void, { query: string; notify: () => void }>();
    return {
      get matches() {
        return matches();
      },
      addEventListener(_type: string, notify: () => void) {
        const row = { query, notify };
        mine.set(notify, row);
        rows.add(row);
      },
      removeEventListener(_type: string, notify: () => void) {
        const row = mine.get(notify);
        if (row) rows.delete(row);
      },
    };
  }

  get leftovers(): number {
    return this.queue.size + this.sight.size + this.sizes.size + this.mediaWatch.size + this.listeners;
  }

  get waiting(): number {
    return this.queue.size;
  }

  async mount(node: ReactNode, strict = false): Promise<Mounted> {
    const { createRoot } = await import("react-dom/client");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const before = this.listeners;
    const root = createRoot(host, { onUncaughtError: (error) => this.errors.push(error) });
    this.listeners = before;
    const wrap = (inner: ReactNode) => (strict ? createElement(StrictMode, null, inner) : inner);
    let live = true;
    act(() => root.render(wrap(node)));
    const mounted: Mounted = {
      host,
      first: loose<HTMLElement>(host.firstElementChild),
      render: (next) => act(() => root.render(wrap(next))),
      unmount: () => {
        if (!live) return;
        live = false;
        act(() => root.unmount());
        host.remove();
      },
    };
    this.roots.push(mounted);
    return mounted;
  }

  tick(count = 1, ms = 16): number {
    let ran = 0;
    for (let i = 0; i < count && this.queue.size > 0; i += 1) {
      this.now += ms;
      const due = [...this.queue.values()];
      this.queue.clear();
      act(() => {
        for (const run of due) run(this.now);
      });
      ran += 1;
    }
    return ran;
  }

  see(ratio: number): void {
    act(() => {
      for (const watch of this.sight) watch.fire({ isIntersecting: ratio > 0, intersectionRatio: ratio });
    });
  }

  resize(box: Partial<Box>): void {
    this.box = { ...this.box, ...box };
    act(() => {
      for (const watch of this.sizes) watch.fire({});
    });
  }

  async flush(): Promise<void> {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
  }

  hideTab(hidden: boolean): void {
    this.pageHidden = hidden;
    this.send(document, "visibilitychange");
  }

  setMedia(query: string, on: boolean): void {
    this.media.set(query, on);
    act(() => {
      for (const row of [...this.mediaWatch]) if (row.query === query) row.notify();
    });
  }

  send(target: EventTarget | Window, type: string, fields: object = {}): Event {
    const event = loose<Event>(new this.window.Event(type, { bubbles: true, cancelable: true }));
    for (const [name, value] of Object.entries(fields)) Object.defineProperty(event, name, { value });
    act(() => void loose<EventTarget>(target).dispatchEvent(event));
    return event;
  }

  pointer(target: EventTarget | Window, type: string, clientX: unknown, clientY: unknown, pointerType = "mouse"): Event {
    return this.send(target, type, { clientX, clientY, pointerType, pointerId: 1 });
  }

  async close(): Promise<void> {
    for (const root of this.roots) root.unmount();
    await this.window.happyDOM.close();
    for (const [name, before] of this.saved) {
      if (before) Object.defineProperty(globalThis, name, before);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
}

export function focusRing(element: Element, shown: boolean): void {
  const real = element.matches.bind(element);
  Reflect.set(element, "matches", (selector: string) => (selector === ":focus-visible" ? shown : real(selector)));
}

export const BAD_NUMBERS: readonly unknown[] = [Number.NaN, Infinity, -Infinity, "7px", null, {}, 1e308, -1e308];

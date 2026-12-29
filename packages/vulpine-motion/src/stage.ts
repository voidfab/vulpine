// What the four effects share: a frame loop that sleeps, a watch on whether anyone can see the element, and teardown.
import { useCallback, useLayoutEffect, useRef, type Ref } from "react";
import { clamp } from "./clamp";

export type Undo = () => void;

/** Run something a browser may refuse; a refusal is `fallback`, never an error on the page. */
export function attempt<T>(run: () => T, fallback: T): T {
  try {
    return run();
  } catch (err) {
    /* REASON: a decorative effect goes without a feature the browser lacks or restricts */
    void err;
    return fallback;
  }
}

export function undoAll(undo: Undo[]): void {
  for (const each of undo.splice(0)) attempt(each, undefined);
}

export function listen(target: EventTarget, type: string, run: (event: Event) => void, capture = false): Undo {
  const options = { passive: true, capture };
  attempt(() => target.addEventListener(type, run, options), undefined);
  return () => target.removeEventListener(type, run, options);
}

/** The longest step one frame may take, in seconds: a stall slows the motion down, it never makes it leap. */
const LONGEST_STEP = 0.05;

export type Loop = { wake: Undo; stop: Undo; readonly running: boolean };

/** Calls `step` once a frame while it answers true. Without animation frames, one long step settles everything. */
export function createLoop(step: (seconds: number) => boolean): Loop {
  let pending = false;
  let id = 0;
  let last = 0;
  const frame = (now: number) => {
    pending = false;
    const seconds = last ? clamp((now - last) / 1000, 0, LONGEST_STEP) : 1 / 60;
    last = now;
    if (step(seconds)) request();
    if (!pending) last = 0;
  };
  const request = () => {
    if (pending) return;
    pending = attempt(() => {
      id = window.requestAnimationFrame(frame);
      return true;
    }, false);
    if (!pending) step(10);
  };
  return {
    wake: request,
    stop: () => {
      if (pending) attempt(() => window.cancelAnimationFrame(id), undefined);
      pending = false;
      last = 0;
    },
    get running() {
      return pending;
    },
  };
}

/** Reports whether the element can be seen (on screen, in a visible tab) and how much of it, now and on change. */
export function watchVisible(el: Element, report: (visible: boolean, ratio: number) => void): Undo {
  const seesAll = { shown: true, ratio: 1 };
  let sight = { shown: false, ratio: 0 };
  const tell = () => report(sight.shown && document.visibilityState !== "hidden", sight.ratio);
  const observer = attempt(() => {
    const made = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        if (!entry) return;
        sight = { shown: entry.isIntersecting, ratio: entry.intersectionRatio };
        tell();
      },
      { threshold: [0, 0.5] },
    );
    made.observe(el);
    return made;
  }, null);
  if (!observer) sight = seesAll;
  const undo = [listen(document, "visibilitychange", tell), () => observer?.disconnect()];
  tell();
  return () => undoAll(undo);
}

/** Whether a focus event is the kind the browser draws a focus ring for. */
export const showsFocusRing = (target: EventTarget | null): target is Element =>
  target instanceof Element && attempt(() => target.matches(":focus-visible"), true);

export const staysInside = (el: Element, event: Event): boolean => {
  const next = Reflect.get(event, "relatedTarget");
  return next instanceof Node && el.contains(next);
};

/** An event's viewport position, or null when it has none. */
export function pointOf(event: Event): { x: number; y: number } | null {
  const x: unknown = Reflect.get(event, "clientX");
  const y: unknown = Reflect.get(event, "clientY");
  if (typeof x !== "number" || typeof y !== "number") return null;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

export type Engine<Options> = { update(options: Options): void; stop: Undo };

/** Runs an engine on an element while it is mounted and hands it every render's options. Needs React 19 refs. */
export function useEngine<El extends Element, Options>(
  start: (el: El) => Engine<Options>,
  options: Options,
  hostRef?: Ref<El>,
): (node: El | null) => Undo {
  const el = useRef<El | null>(null);
  const engine = useRef<Engine<Options> | null>(null);
  useLayoutEffect(() => {
    if (!el.current) return undefined;
    const running = start(el.current);
    engine.current = running;
    return () => {
      engine.current = null;
      running.stop();
    };
  }, [start]);
  useLayoutEffect(() => engine.current?.update(options));
  return useCallback(
    (node: El | null) => {
      el.current = node;
      const letGo = giveTo(hostRef, node);
      return () => {
        el.current = null;
        letGo();
      };
    },
    [hostRef],
  );
}

/** Fills the host's ref. Taking it back is the host's own cleanup when its callback returned one. */
function giveTo<El>(ref: Ref<El> | undefined, node: El | null): Undo {
  if (typeof ref === "function") {
    const cleanup = ref(node);
    return typeof cleanup === "function" ? cleanup : () => void ref(null);
  }
  if (!ref) return () => {};
  ref.current = node;
  return () => {
    ref.current = null;
  };
}

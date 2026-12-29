// A sheaf of fine drifting lines behind the host's content. threadsPainter.ts draws; this decides when.
import { useCallback, useState, type ComponentProps, type CSSProperties } from "react";
import { clamp } from "./clamp";
import { subscribeMediaQuery, useReducedMotion } from "./reducedMotion";
import { attempt, createLoop, listen, pointOf, undoAll, useEngine, watchVisible, type Engine, type Undo } from "./stage";
import { createPainter, type Look, type Painter } from "./threadsPainter";
import { cssColor, flag, num, parseRgb, type Rgba } from "./values";

/** Any CSS color, red, green and blue from 0 to 255, or `"currentColor"` for the surrounding text color. */
export type ThreadColor = string | readonly [number, number, number];

export type ThreadsProps = Omit<ComponentProps<"div">, "color" | "children" | "dangerouslySetInnerHTML"> & {
  color?: ThreadColor;
  /** The far, faint side of the sheaf. Default: `color`. */
  farColor?: ThreadColor;
  /** 1 to 300. */
  count?: number;
  /** Boldest line in pixels, 0.2 to 8. */
  weight?: number;
  /** 0 crisp to 4 hazy. */
  softness?: number;
  /** Wave height, 0 flat to 3. */
  wave?: number;
  /** Width of the sheaf against the box, 0 to 2. */
  spread?: number;
  /** 0.1 one broad bend to 6 many ripples. */
  frequency?: number;
  /** 0 still to 5 brisk. */
  speed?: number;
  /** Where along the lines they begin to loosen, 0 to 1. */
  loosenAt?: number;
  /** How differently from line to line, 0 to 1. */
  loosenSpread?: number;
  /** Degrees; positive rises to the right. */
  slant?: number;
  seed?: number;
  /** How much fainter the far side is, 0 to 1. */
  thinning?: number;
  /** 0 to 3, around 1. */
  brightness?: number;
  /** 0 to 1. */
  edgeFade?: number;
  opacity?: number;
  /** The pointer gently changes the flow. */
  sway?: boolean;
  /** How far the lines part around the pointer, 0 to 1. */
  parting?: number;
  paused?: boolean;
  reducedMotion?: boolean;
};

type Options = {
  look: Omit<Look, "near" | "far">;
  color: string;
  farColor: string;
  speed: number;
  sway: boolean;
  parting: number;
  paused: boolean;
  still: boolean;
  report(state: { drawing: boolean; fade: boolean }): void;
};

const WHITE: Rgba = [1, 1, 1, 1];
const TAU = Math.PI * 2;
/** Radians a second for each wave. No two share a period, so the field never comes round again. */
const RATES = [0.211, 0.157, 0.263, 0.097];
const SWAY_LAG = 0.55;
const PART_LAG = 0.22;

/** Four starting phases from a seed: the fractions of its multiples of four irrational numbers. */
const phasesFrom = (seed: number) =>
  [0.754877666, 0.569840291, 0.819172513, 0.671043607].map((step) => (((seed + 1) * step) % 1) * TAU);

function startThreads(root: HTMLElement): Engine<Options> {
  const canvas = document.createElement("canvas");
  root.append(canvas);
  let painter: Painter | null = null;
  let options: Options | null = null;
  let drawnFor = "";
  let look: Look | null = null;
  let phases: number[] = [];
  let visible = false;
  let stale = true;
  let size = { width: 0, height: 0 };
  let pointer: { x: number; y: number } | null = null;
  let pointerWatch: Undo[] = [];
  let densityWatch: Undo = () => {};
  const sway = { x: 0, y: 0 };
  const part = { x: 0, y: 0, pull: 0 };

  const density = () => clamp(window.devicePixelRatio, 1, 3, 1);

  const measure = () => {
    const next = { width: root.clientWidth || 0, height: root.clientHeight || 0 };
    const same = next.width === size.width && next.height === size.height;
    size = next;
    return !same;
  };

  /** A color the page understands, as numbers. The canvas wears it so that variables and schemes resolve. */
  const resolve = (color: string): Rgba => {
    const direct = parseRgb(color);
    if (direct) return direct;
    const safe = cssColor(color);
    if (!safe) return WHITE;
    canvas.style.color = "";
    canvas.style.color = safe;
    if (!canvas.style.color) return WHITE;
    const worn = getComputedStyle(canvas).color;
    canvas.style.color = "";
    return parseRgb(worn) ?? throughPixel(worn) ?? WHITE;
  };

  const paint = () => {
    if (!painter || !options || !look || !visible) {
      stale = true;
      return;
    }
    stale = false;
    if (size.width <= 0 || size.height <= 0) return;
    const moment = {
      phases,
      sway: [sway.x, sway.y] as const,
      part: [part.x, part.y, part.pull * options.parting] as const,
    };
    painter.paint(look, moment, size.width, size.height, density());
  };

  const drifts = (o: Options) => !o.paused && o.speed > 0;
  const canRun = () => painter !== null && visible && size.width > 0 && size.height > 0;

  const loop = createLoop((seconds) => {
    if (!options || !canRun()) return false;
    const drifting = drifts(options);
    if (drifting) {
      phases = phases.map((phase, i) => (phase + RATES[i]! * options!.speed * seconds) % TAU);
    }
    const toward = (now: number, goal: number, lag: number) => {
      const next = goal + (now - goal) * Math.exp(-seconds / lag);
      return Math.abs(next - goal) < 0.002 ? goal : next;
    };
    const swayed = options.sway && pointer ? pointer : null;
    const aside = { x: swayed ? (swayed.x / size.width) * 2 - 1 : 0, y: swayed ? 1 - (swayed.y / size.height) * 2 : 0 };
    sway.x = toward(sway.x, aside.x, SWAY_LAG);
    sway.y = toward(sway.y, aside.y, SWAY_LAG);
    const parted = options.parting > 0 && pointer ? pointer : null;
    if (parted && part.pull === 0) Object.assign(part, parted);
    const goal = { x: parted?.x ?? part.x, y: parted?.y ?? part.y, pull: parted ? 1 : 0 };
    part.x = toward(part.x, goal.x, PART_LAG);
    part.y = toward(part.y, goal.y, PART_LAG);
    part.pull = toward(part.pull, goal.pull, PART_LAG);
    paint();
    const eased =
      sway.x === aside.x && sway.y === aside.y && part.x === goal.x && part.y === goal.y && part.pull === goal.pull;
    return drifting || !eased;
  });

  /** Start or stop to suit the options; a still picture is drawn only when it would differ. */
  const settle = (changed: boolean) => {
    if (!options) return;
    if (options.still) {
      loop.stop();
      Object.assign(sway, { x: 0, y: 0 });
      part.pull = 0;
    } else if (canRun() && (drifts(options) || loop.running)) {
      loop.wake();
      return;
    }
    if (changed || stale) paint();
  };

  const recolor = () => {
    if (!options) return;
    const near = resolve(options.color);
    look = { ...options.look, near, far: resolve(options.farColor) };
  };

  const track = (event: Event) => {
    const at = Reflect.get(event, "type") === "pointermove" || event.type === "pointerdown" ? pointOf(event) : null;
    const box = root.getBoundingClientRect();
    const inside = at && at.x >= box.left && at.x <= box.right && at.y >= box.top && at.y <= box.bottom;
    const before = pointer;
    const across = (point: number, from: number, drawn: number, laid: number) => ((point - from) / (drawn || 1)) * laid;
    pointer = inside
      ? { x: across(at.x, box.left, box.width, size.width), y: across(at.y, box.top, box.height, size.height) }
      : null;
    if ((before || pointer) && canRun()) loop.wake();
  };

  const watchPointer = (wanted: boolean) => {
    if (wanted === pointerWatch.length > 0) return;
    if (!wanted) {
      undoAll(pointerWatch);
      pointer = null;
      if (options && !options.still && canRun() && (part.pull || sway.x || sway.y)) loop.wake();
      return;
    }
    const lifted = (event: Event) => {
      if (event.type === "pointercancel" || Reflect.get(event, "pointerType") === "touch") track(event);
    };
    pointerWatch = [
      listen(window, "pointermove", track),
      listen(window, "pointerdown", track),
      listen(window, "pointerup", lifted),
      listen(window, "pointercancel", lifted),
      listen(window, "blur", track),
      listen(document.documentElement, "pointerleave", track),
    ];
  };

  const open = () => {
    painter = createPainter(canvas);
    if (painter) measure();
    stale = true;
    options?.report({ drawing: painter !== null, fade: !options.still });
    settle(true);
  };
  const close = () => {
    loop.stop();
    painter = null;
    options?.report({ drawing: false, fade: false });
  };

  const resized = () => {
    if (measure()) settle(true);
  };
  /** The page may look different now; only a color that comes out different is worth a new picture. */
  const recolored = () => {
    const before = look;
    recolor();
    const same = (a?: Rgba, b?: Rgba) => a?.every((channel, i) => channel === b?.[i]) ?? false;
    if (!same(before?.near, look?.near) || !same(before?.far, look?.far)) settle(true);
  };
  const watchDensity = () => {
    densityWatch();
    densityWatch = subscribeMediaQuery(`(resolution: ${window.devicePixelRatio || 1}dppx)`, () => {
      watchDensity();
      settle(true);
    });
  };

  const undo = [
    listen(canvas, "webglcontextrestored", open),
    watchLoss(canvas, close),
    subscribeMediaQuery("(prefers-color-scheme: dark)", recolored),
    watchPageTheme(recolored),
    watchVisible(root, (seen) => {
      visible = seen;
      if (!seen) loop.stop();
      else settle(false);
    }),
    attempt(() => {
      const observer = new ResizeObserver(resized);
      observer.observe(root);
      return () => observer.disconnect();
    }, () => {}),
    () => densityWatch(),
  ];
  watchDensity();

  return {
    update(next) {
      const first = options === null;
      const { report, still, paused, speed, sway: swaying, parting, ...picture } = next;
      const key = JSON.stringify(picture);
      const changed = key !== drawnFor;
      const seeded = options?.look.seed !== next.look.seed;
      const loosened = options?.parting !== parting && part.pull > 0;
      options = next;
      drawnFor = key;
      if (seeded) phases = phasesFrom(next.look.seed);
      if (changed) recolor();
      if (first) open();
      watchPointer(!still && (swaying || parting > 0));
      if (!first) settle(changed || loosened);
    },
    stop() {
      undoAll(undo);
      undoAll(pointerWatch);
      loop.stop();
      painter?.free();
      painter = null;
      canvas.remove();
    },
  };
}

/** `preventDefault` tells the browser that the context may come back. */
function watchLoss(canvas: HTMLCanvasElement, lost: Undo): Undo {
  const run = (event: Event) => {
    event.preventDefault();
    lost();
  };
  canvas.addEventListener("webglcontextlost", run);
  return () => canvas.removeEventListener("webglcontextlost", run);
}

/** Pages often switch theme with a class or attribute on the root or the body. */
function watchPageTheme(changed: Undo): Undo {
  return attempt(() => {
    const observer = new MutationObserver(changed);
    for (const el of [document.documentElement, document.body]) observer.observe(el, { attributes: true });
    return () => observer.disconnect();
  }, () => {});
}

/** Newer color spaces compute to `oklch(...)` and the like: paint one pixel and read it back. */
function throughPixel(color: string): Rgba | null {
  return attempt(() => {
    const dot = document.createElement("canvas");
    dot.width = dot.height = 1;
    const context = dot.getContext("2d");
    if (!context) return null;
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const [r = 255, g = 255, b = 255, a = 255] = context.getImageData(0, 0, 1, 1).data;
    return [r / 255, g / 255, b / 255, a / 255] as const;
  }, null);
}

/** One CSS color string from what the host gave; channels are held to 0..255 and anything unusable is white. */
function readColor(color: unknown): string {
  if (typeof color === "string") return color;
  if (!Array.isArray(color) || color.length !== 3) return "#fff";
  const channels = color.map((c) => (typeof c === "number" && !Number.isNaN(c) ? Math.max(0, Math.min(255, c)) : 255));
  return `rgb(${channels.map((c) => c.toFixed(2)).join(" ")})`;
}

export function Threads(props: ThreadsProps) {
  const {
    color, farColor, count, weight, softness, wave, spread, frequency, speed, loosenAt, loosenSpread, slant, seed,
    thinning, brightness, edgeFade, opacity, sway, parting, paused, reducedMotion,
    ref: hostRef, className, style, ...rest
  } = props;
  const still = useReducedMotion(reducedMotion);
  const [state, setState] = useState({ drawing: false, fade: false });
  const report = useCallback((next: typeof state) => setState(next), []);
  const ref = useEngine<HTMLDivElement, Options>(
    startThreads,
    {
      look: {
        count: Math.round(num(count, 1, 300, 100)),
        weight: num(weight, 0.2, 8, 1.1),
        softness: num(softness, 0, 4, 1),
        wave: num(wave, 0, 3, 1),
        spread: num(spread, 0, 2, 0.55),
        frequency: num(frequency, 0.1, 6, 1),
        loosenAt: num(loosenAt, 0, 1, 0.18),
        loosenSpread: num(loosenSpread, 0, 1, 0.35),
        slant: (num(slant, -36_000, 36_000, 9) % 360) * (-Math.PI / 180),
        seed: num(seed, -1e6, 1e6, 0) % 997,
        thinning: num(thinning, 0, 1, 0.75),
        brightness: num(brightness, 0, 3, 1),
        edgeFade: num(edgeFade, 0, 1, 0),
      },
      color: readColor(color),
      farColor: readColor(farColor === undefined ? color : farColor),
      speed: num(speed, 0, 5, 1),
      sway: flag(sway, false),
      parting: num(parting, 0, 1, 0),
      paused: flag(paused, false),
      still,
      report,
    },
    hostRef,
  );
  const look: CSSProperties & Record<`--${string}`, number> = {
    "--vlp-threads-opacity": num(opacity, 0, 1, 1),
    ...style,
  };
  return (
    <div
      {...rest}
      ref={ref}
      className={`vlp-threads ${className ?? ""}`.trim()}
      style={look}
      aria-hidden="true"
      data-state={state.drawing ? "drawing" : "unavailable"}
      data-fade={state.fade ? "" : undefined}
    />
  );
}

// A card that leans toward the pointer. The wrapper stays put and listens; the plane inside it moves.
import type { CSSProperties, ReactNode } from "react";
import { stepSpring } from "./clamp";
import { useReducedMotion } from "./reducedMotion";
import {
  createLoop, listen, pointOf, showsFocusRing, staysInside, undoAll, useEngine, watchVisible, type Engine,
} from "./stage";
import { cssDistance, num, parseRgb } from "./values";

export type TiltProps = {
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Greatest lean in degrees, 0 to 24. */
  lean?: number;
  /** Scale while lifted, 0.8 to 1.3. */
  lift?: number;
  /** Viewing distance: pixels, or a CSS length. Smaller is more dramatic. */
  perspective?: number | string;
  /** 0 snappy to 1 languid. */
  heaviness?: number;
  /** Highlight strength, 0 to 1. */
  glare?: number;
  /** Hex or rgb(). */
  glareColor?: string;
  /** Shadow strength, 0 to 1. Its color is the `--vlp-tilt-shadow` custom property. */
  shadow?: number;
  reducedMotion?: boolean;
};

type Options = {
  lean: number;
  lift: number;
  perspective: string;
  heaviness: number;
  glare: number;
  shadow: number;
  still: boolean;
};

/** Where the card is and where it is heading: sideways and downward pull (-1 to 1) and how far it is lifted. */
const AXES = ["across", "down", "lifted"] as const;
const DAMPING = 0.78;
const FLAT = { across: 0, down: 0, lifted: 0 };
const LEVEL = { across: 0, down: 0, lifted: 1 };

function startTilt(root: HTMLElement): Engine<Options> {
  const plane = root.querySelector<HTMLElement>(".vlp-tilt-plane")!;
  const now = { ...FLAT };
  const speed = { ...FLAT };
  let goal = FLAT;
  let focused = false;
  let hover: typeof FLAT | null = null;
  let visible = false;
  let options: Options | null = null;

  const rest = () => {
    loop.stop();
    goal = FLAT;
    Object.assign(now, FLAT);
    Object.assign(speed, FLAT);
    plane.removeAttribute("style");
    root.removeAttribute("data-active");
  };

  const paint = (o: Options) => {
    const reach = Math.max(1, Math.hypot(now.across, now.down));
    const x = now.across / reach;
    const y = now.down / reach;
    const lifted = Math.max(0, Math.min(1, now.lifted));
    const put = (name: string, value: string) => plane.style.setProperty(name, value);
    const turn = `rotateX(${(-y * o.lean).toFixed(3)}deg) rotateY(${(x * o.lean).toFixed(3)}deg)`;
    plane.style.transform = `perspective(${o.perspective}) ${turn} scale(${(1 + (o.lift - 1) * now.lifted).toFixed(4)})`;
    put("--vlp-gx", `${(50 + x * 45).toFixed(1)}%`);
    put("--vlp-gy", `${(50 + y * 45).toFixed(1)}%`);
    put("--vlp-glare", (o.glare * lifted).toFixed(3));
    put("--vlp-shade", `${(o.shadow * lifted * 100).toFixed(1)}%`);
    put("--vlp-sx", `${(-x * 14).toFixed(1)}px`);
    put("--vlp-sy", `${(16 - y * 12).toFixed(1)}px`);
  };

  const loop = createLoop((seconds) => {
    if (!options) return false;
    const stiffness = 14 - 9 * options.heaviness;
    let moving = false;
    for (const axis of AXES) {
      const next = stepSpring(now[axis], speed[axis], goal[axis], stiffness, DAMPING, seconds);
      const done = Math.abs(next.pos - goal[axis]) < 0.004 && Math.abs(next.vel) < 0.04;
      now[axis] = done ? goal[axis] : next.pos;
      speed[axis] = done ? 0 : next.vel;
      moving ||= !done;
    }
    if (moving || goal.lifted > 0) paint(options);
    else rest();
    return moving;
  });

  /** The corner rounding of the host's wrapper, or of the single thing it wraps, for the highlight and shadow. */
  const matchCorners = () => {
    const own = getComputedStyle(root).borderRadius;
    const inner = plane.firstElementChild;
    const bare = !own || /^0(?:px|%)?$/.test(own);
    const radius = bare && inner && !inner.matches(".vlp-tilt-light") ? getComputedStyle(inner).borderRadius : own;
    plane.style.setProperty("--vlp-corners", radius || "0px");
  };

  const head = (next: typeof FLAT) => {
    if (!options || options.still || !visible) return;
    if (next.lifted > 0 && !root.hasAttribute("data-active")) {
      root.setAttribute("data-active", "");
      matchCorners();
    }
    if (AXES.every((axis) => next[axis] === goal[axis])) return;
    goal = next;
    loop.wake();
  };
  const settle = () => head(hover ?? (focused ? LEVEL : FLAT));
  const leave = () => {
    hover = null;
    settle();
  };

  const follow = (event: Event) => {
    if (Reflect.get(event, "pointerType") === "touch") return;
    const at = pointOf(event);
    const box = root.getBoundingClientRect();
    const share = (point: number, from: number, size: number) =>
      size > 0 ? Math.max(-1, Math.min(1, ((point - from) / size) * 2 - 1)) : 0;
    hover = {
      across: at ? share(at.x, box.left, box.width) : 0,
      down: at ? share(at.y, box.top, box.height) : 0,
      lifted: 1,
    };
    settle();
  };

  const undo = [
    listen(root, "pointerenter", follow),
    listen(root, "pointermove", follow),
    listen(root, "pointerleave", leave),
    listen(root, "pointercancel", leave),
    listen(root, "focusin", (event) => {
      const held = focused;
      focused = showsFocusRing(event.target);
      // The keyboard lifts the card level, whatever a resting mouse last asked for.
      if (focused) head(LEVEL);
      else if (held) settle();
    }),
    listen(root, "focusout", (event) => {
      if (!focused || staysInside(root, event)) return;
      focused = false;
      settle();
    }),
    watchVisible(root, (seen) => {
      visible = seen;
      if (seen) return;
      hover = null;
      rest();
    }),
  ];

  return {
    update(next) {
      const before = options;
      options = next;
      if (next.still) rest();
      else if (before && goal.lifted > 0 && !loop.running) paint(next);
    },
    stop() {
      undoAll(undo);
      rest();
    },
  };
}

export function Tilt(props: TiltProps) {
  const still = useReducedMotion(props.reducedMotion);
  const ref = useEngine<HTMLDivElement, Options>(startTilt, {
    lean: num(props.lean, 0, 24, 7),
    lift: num(props.lift, 0.8, 1.3, 1.02),
    perspective: cssDistance(props.perspective, "900px"),
    heaviness: num(props.heaviness, 0, 1, 0.4),
    glare: num(props.glare, 0, 1, 0.22),
    shadow: num(props.shadow, 0, 1, 0.35),
    still,
  });
  const [red, green, blue] = parseRgb(props.glareColor) ?? [1, 1, 1];
  const channels = [red, green, blue].map((c) => Math.round(c * 255)).join(" ");
  const light: CSSProperties & Record<`--${string}`, string> = { "--vlp-glare-rgb": channels };
  return (
    <div ref={ref} className={`vlp-tilt ${props.className ?? ""}`.trim()} style={props.style}>
      <div className="vlp-tilt-plane">
        {props.children}
        <span className="vlp-tilt-light" style={light} aria-hidden="true" />
      </div>
    </div>
  );
}

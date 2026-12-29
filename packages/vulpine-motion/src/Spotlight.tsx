// A card lit by the pointer. Layout and light are CSS; the engine only moves a few custom properties.
import type { ComponentProps, CSSProperties } from "react";
import { clamp } from "./clamp";
import { useReducedMotion } from "./reducedMotion";
import {
  createLoop, listen, pointOf, showsFocusRing, staysInside, undoAll, useEngine, watchVisible, type Engine, type Undo,
} from "./stage";
import { cssColor, flag, num, oneOf } from "./values";
import { createWander } from "./wander";

export type SpotlightProps = Omit<ComponentProps<"div">, "color" | "dangerouslySetInnerHTML"> & {
  /** Any CSS color, `var(--x)` included. Default: `--vlp-spot-light`, else the text color. */
  light?: string;
  /** Strength of the pool, 0 to 1. */
  strength?: number;
  /** Diameter of the pool in pixels, 40 to 2000. */
  size?: number;
  /** 0 a defined spot to 1 a diffuse glow. */
  softness?: number;
  shape?: "round" | "beam";
  /** How strongly the border catches the light, 0 to 1. */
  rim?: number;
  /** How far outside the card the pointer is noticed, 0 to 400 pixels. */
  reach?: number;
  /** 0 instant to 1 lazy. */
  lag?: number;
  drift?: boolean;
  swell?: boolean;
  /** Fine grain in the lit area, 0 to 1. */
  grain?: number;
  theme?: "auto" | "light" | "dark";
  reducedMotion?: boolean;
};

type Options = { reach: number; lag: number; drift: boolean; swell: boolean; still: boolean };
type Point = { x: number; y: number };

// Seconds: how long each part of the light takes to get most of the way to where it is going.
const RISE = 0.09;
const FADE = 0.28;
const PRESS = 0.07;
const RELEASE = 0.2;
const TAKE_OVER = 0.16;
const HAND_BACK = 0.7;
const DRIFT_GLOW = 0.45;

const ease = (from: number, to: number, seconds: number, time: number) =>
  time > 0 ? to + (from - to) * Math.exp(-seconds / time) : to;
const mix = (a: number, b: number, share: number) => a + (b - a) * share;

/** Every card on a page drifts its own way, the same way on every visit. */
let cards = 0;

function startSpotlight(root: HTMLElement): Engine<Options> {
  const lights = root.querySelector<HTMLElement>(".vlp-spot-lights")!;
  const wander = createWander((cards += 1));
  /** `taken` is how far the pointer or the focus has the light: 0 it drifts on its own, 1 it is theirs. */
  const spot = { x: 0, y: 0, glow: 0, swell: 0, taken: 0 };
  let options: Options | null = null;
  let visible = false;
  let pointer: Point | null = null;
  let focus: Element | null = null;
  let preferred: "pointer" | "focus" = "pointer";
  let leader: "pointer" | "focus" | null = null;
  /** Where the leader has the light, or last had it, in the card's own pixels. */
  let led: Point = { x: 0, y: 0 };
  let pressed = false;
  let corner: Point = { x: 0, y: 0 };
  let pageWatch: Undo[] = [];

  /** The card's box, and a viewport point in the card's own pixels (inside its border, before any scaling). */
  const measure = () => {
    const box = root.getBoundingClientRect();
    corner = { x: box.left, y: box.top };
    const scale = (drawn: number, laid: number) => (drawn > 0 && laid > 0 ? drawn / laid : 1);
    const sx = scale(box.width, root.offsetWidth);
    const sy = scale(box.height, root.offsetHeight);
    const local = (at: Point): Point => ({
      x: (at.x - box.left) / sx - (root.clientLeft || 0),
      y: (at.y - box.top) / sy - (root.clientTop || 0),
    });
    return { box, local, width: box.width / sx, height: box.height / sy };
  };

  /** Settle who leads the light, and answer with how bright they make it. The drift is what is left without them. */
  const consult = (o: Options) => {
    const { box, local, width, height } = measure();
    const byPointer = () => {
      if (!pointer) return 0;
      const away = Math.hypot(
        Math.max(box.left - pointer.x, 0, pointer.x - box.right),
        Math.max(box.top - pointer.y, 0, pointer.y - box.bottom),
      );
      const glow = away === 0 ? 1 : away < o.reach ? 0.6 * (1 - away / o.reach) ** 1.5 : 0;
      if (glow === 0) return 0;
      leader = "pointer";
      led = local(pointer);
      return glow;
    };
    const byFocus = () => {
      if (!focus?.isConnected) return 0;
      const at = focus.getBoundingClientRect();
      const middle = local({ x: at.left + at.width / 2, y: at.top + at.height / 2 });
      leader = "focus";
      led = { x: clamp(middle.x, 0, width), y: clamp(middle.y, 0, height) };
      return 1;
    };
    leader = null;
    const glow = preferred === "focus" ? byFocus() || byPointer() : byPointer() || byFocus();
    return { glow, width, height };
  };

  const paint = () => {
    const put = (name: string, value: string) => lights.style.setProperty(name, value);
    if (spot.glow <= 0) {
      lights.removeAttribute("data-lit");
      lights.removeAttribute("style");
      return;
    }
    lights.setAttribute("data-lit", "");
    put("--vlp-x", `${spot.x.toFixed(1)}px`);
    put("--vlp-y", `${spot.y.toFixed(1)}px`);
    put("--vlp-glow", spot.glow.toFixed(3));
    put("--vlp-swell", spot.swell.toFixed(3));
  };

  const loop = createLoop((seconds) => {
    if (!options || !visible) return false;
    const { glow: asked, width, height } = consult(options);
    // A pointer that only comes near takes the drifting light bit by bit, and has it all once it asks for more.
    const claim = options.drift ? Math.min(1, asked / DRIFT_GLOW) : 1;
    const glow = options.drift ? Math.max(asked, DRIFT_GLOW) : asked;
    const appears = spot.glow === 0;
    const nearly = Math.abs(spot.taken - claim) < 0.004;
    const time = claim > spot.taken ? TAKE_OVER : HAND_BACK;
    spot.taken = appears || nearly ? claim : ease(spot.taken, claim, seconds, time);
    const goal = { ...led };
    if (spot.taken < 1) {
      const idle = wander(seconds);
      goal.x = mix(idle.x * width, led.x, spot.taken);
      goal.y = mix(idle.y * height, led.y, spot.taken);
    }
    if (appears) Object.assign(spot, goal);
    const lag = options.lag * 0.35;
    spot.x = ease(spot.x, goal.x, seconds, lag);
    spot.y = ease(spot.y, goal.y, seconds, lag);
    spot.glow = ease(spot.glow, glow, seconds, glow > spot.glow ? RISE : FADE);
    const swell = pressed && options.swell ? 1 : 0;
    spot.swell = ease(spot.swell, swell, seconds, swell ? PRESS : RELEASE);
    const settled =
      spot.taken === 1 &&
      Math.abs(spot.glow - glow) < 0.004 &&
      Math.abs(spot.swell - swell) < 0.004 &&
      Math.hypot(spot.x - goal.x, spot.y - goal.y) < 0.2;
    if (settled) Object.assign(spot, goal, { glow, swell });
    paint();
    return !settled;
  });

  const respond = () => {
    if (!options || !visible) return;
    const { glow } = consult(options);
    if (!options.still) {
      if (options.drift || glow > 0 || spot.glow > 0) loop.wake();
      return;
    }
    loop.stop();
    Object.assign(spot, led, { glow, swell: 0 });
    paint();
  };

  const track = (event: Event) => {
    const at = pointOf(event);
    if (!at) return;
    // After a scroll browsers repeat a resting mouse's position; that is no reason to take the light off the focus.
    const moved = event.type !== "pointermove" || at.x !== pointer?.x || at.y !== pointer.y;
    pointer = at;
    if (moved) preferred = "pointer";
    respond();
  };
  const forget = () => {
    pointer = null;
    pressed = false;
    respond();
  };
  const isTouch = (event: Event) => Reflect.get(event, "pointerType") === "touch";

  const watchPage = () => [
    listen(window, "pointermove", track),
    listen(window, "pointerdown", (event) => {
      const at = pointOf(event);
      if (!at) return;
      const { box } = measure();
      pressed = at.x >= box.left && at.x <= box.right && at.y >= box.top && at.y <= box.bottom;
      track(event);
    }),
    listen(window, "pointerup", (event) => {
      if (isTouch(event)) return forget();
      pressed = false;
      respond();
    }),
    listen(window, "pointercancel", forget),
    listen(document.documentElement, "pointerleave", forget),
    listen(window, "blur", () => {
      focus = null;
      forget();
    }),
    listen(
      window,
      "scroll",
      () => {
        // The card moves away under the pointer; a focused element takes the light along.
        const before = corner;
        const under = leader === "pointer" ? spot.taken : 0;
        measure();
        const [across, down] = [before.x - corner.x, before.y - corner.y];
        led = { x: led.x + across * under, y: led.y + down * under };
        spot.x += across * under;
        spot.y += down * under;
        respond();
      },
      true,
    ),
  ];

  const undo = [
    listen(root, "focusin", (event) => {
      focus = showsFocusRing(event.target) ? event.target : null;
      if (focus) preferred = "focus";
      respond();
    }),
    listen(root, "focusout", (event) => {
      if (staysInside(root, event)) return;
      focus = null;
      respond();
    }),
    watchVisible(root, (seen) => {
      if (seen === visible) return;
      visible = seen;
      if (seen) {
        pageWatch = watchPage();
        respond();
        return;
      }
      undoAll(pageWatch);
      loop.stop();
      pointer = null;
      pressed = false;
      if (!options?.drift) spot.glow = 0;
      spot.swell = 0;
      paint();
    }),
  ];

  return {
    update(next) {
      const before = options;
      options = next;
      const same = before && before.still === next.still && before.drift === next.drift && before.reach === next.reach;
      if (!same) respond();
    },
    stop() {
      undoAll(undo);
      undoAll(pageWatch);
      loop.stop();
      spot.glow = 0;
      paint();
    },
  };
}

export function Spotlight(props: SpotlightProps) {
  const {
    light, strength, size, softness, shape, rim, reach, lag, drift, swell, grain, theme, reducedMotion,
    ref: hostRef, className, style, children, ...rest
  } = props;
  const still = useReducedMotion(reducedMotion);
  const ref = useEngine<HTMLDivElement, Options>(
    startSpotlight,
    {
      reach: num(reach, 0, 400, 90),
      lag: num(lag, 0, 1, 0.25),
      drift: flag(drift, false),
      swell: flag(swell, true),
      still,
    },
    hostRef,
  );
  const diameter = num(size, 40, 2000, 380);
  const soft = num(softness, 0, 1, 0.88);
  const grit = num(grain, 0, 1, 0);
  const color = cssColor(light);
  const look: CSSProperties & Record<`--${string}`, string | number> = {
    "--vlp-spot-r": `${diameter / 2}px`,
    "--vlp-spot-core": `${Math.round((1 - soft) * 80)}%`,
    "--vlp-spot-flat": ((1 - soft) * 0.8).toFixed(2),
    "--vlp-spot-strength": num(strength, 0, 1, 0.2),
    "--vlp-spot-rim": num(rim, 0, 1, 0.55),
    "--vlp-spot-half": `${((Math.atan2(diameter / 2, 420) * 180) / Math.PI).toFixed(1)}deg`,
    ...(color && { "--vlp-spot-color": color }),
    ...(grit > 0 && { "--vlp-spot-grit": grit }),
    ...style,
  };
  return (
    <div
      {...rest}
      ref={ref}
      className={`vlp-spot ${className ?? ""}`.trim()}
      style={look}
      data-shape={oneOf(shape, ["round", "beam"])}
      data-theme={oneOf(theme, ["auto", "light", "dark"])}
    >
      <span className="vlp-spot-lights" aria-hidden="true">
        <span className="vlp-spot-pool" />
        {grit > 0 && <span className="vlp-spot-grain" />}
        <span className="vlp-spot-rim" />
      </span>
      {children}
    </div>
  );
}

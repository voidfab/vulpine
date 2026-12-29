// The counter's wheels. At rest a number is plain text; this adds a wheel over each digit that has somewhere to go,
// turns it once a frame, and takes it all away again.
import { clamp, stepSpring } from "./clamp";
import type { Piece, Reading } from "./counterReading";
import { createLoop, undoAll, watchVisible, type Engine } from "./stage";

export type Direction = "auto" | "up" | "down" | "shortest";

export type WheelOptions = {
  reading: Reading;
  /** Every piece on the page, leaving ones included. */
  pieces: readonly Piece[];
  direction: Direction;
  settle: number;
  bounce: number;
  stagger: number;
  smear: boolean;
  spin: boolean;
  tabular: boolean;
  still: boolean;
  /** Called when nothing moves any more and leaving pieces are still in the picture. */
  onRest(reading: Reading): void;
};

type Wheel = {
  el: HTMLElement;
  digit: number | null;
  /** The numeral at the window, counted on past 9 and below 0, so 12.5 is halfway from a 2 to a 3. */
  at: number;
  speed: number;
  goal: number;
  wait: number;
  /** 0 closed to 1 full width. */
  open: number;
  openSpeed: number;
  openGoal: number;
  /** Laid-out width in em. */
  width: number;
  /** Widths of the ten numerals in em, when they are allowed to differ. */
  widths: readonly number[] | null;
  drum: HTMLElement | null;
  cells: HTMLElement[];
};

const TURN = 10;
/** Wheels past this many start together, so a very long number does not take a very long time. */
const MOST_STAGGERED = 24;

const wrap = (n: number) => ((n % TURN) + TURN) % TURN;

/** The nearest place showing `digit` in the asked direction, from wherever the wheel is now. */
function placeFor(at: number, digit: number, direction: Direction): number {
  let ahead = wrap(digit - at);
  // A wheel resting a hair past its numeral is on it, not a full turn away.
  if (ahead > TURN - 0.4) ahead -= TURN;
  const short = ahead > TURN / 2 ? ahead - TURN : ahead;
  const down = ahead > 0.4 ? ahead - TURN : ahead;
  return Math.round(at + (direction === "up" ? ahead : direction === "down" ? down : short));
}

const fall = (from: number, to: number, x: number) => {
  const t = clamp((x - from) / (to - from), 0, 1);
  return 1 - t * t * (3 - 2 * t);
};

const widthIn = (el: Element) => {
  const style = getComputedStyle(el);
  const em = Number.parseFloat(style.fontSize);
  const width = Number.parseFloat(style.width) / em;
  return Number.isFinite(width) ? width : 0;
};

export function startWheels(root: HTMLElement): Engine<WheelOptions> {
  const wheels = new Map<string, Wheel>();
  let options: WheelOptions | null = null;
  let visible = false;
  let ratio = 0;
  let viewed = false;

  const undress = (wheel: Wheel) => {
    wheel.drum?.remove();
    wheel.el.removeAttribute("style");
    wheel.el.removeAttribute("data-rolling");
  };

  const rest = () => {
    loop.stop();
    for (const wheel of wheels.values()) undress(wheel);
    wheels.clear();
    if (options && options.pieces !== options.reading.pieces) options.onRest(options.reading);
  };

  const paint = (wheel: Wheel, o: WheelOptions) => {
    const open = clamp(wheel.open, 0, 1);
    let width = wheel.width;
    if (wheel.drum) {
      const near = Math.round(wheel.at);
      wheel.cells.forEach((cell, i) => {
        const numeral = near + i - 1;
        const off = numeral - wheel.at;
        cell.textContent = o.reading.numerals[wrap(numeral)]!;
        cell.style.transform = `translateY(${(off * 100).toFixed(2)}%)`;
        cell.style.opacity = fall(0.55, 1, Math.abs(off)).toFixed(3);
      });
      if (wheel.widths) {
        const low = Math.floor(wheel.at);
        const mix = wheel.at - low;
        const rolled = wheel.widths[wrap(low)]! * (1 - mix) + wheel.widths[wrap(low + 1)]! * mix;
        width += rolled - wheel.widths[wheel.digit ?? 0]!;
      }
      const fast = o.smear ? clamp((Math.abs(wheel.speed) - 5) / 20, 0, 1) : 0;
      wheel.drum.style.setProperty("--vlp-fast", fast.toFixed(3));
      wheel.drum.toggleAttribute("data-fast", fast > 0);
    }
    const spare = (width * open - wheel.width) / 2;
    wheel.el.style.marginInline = Math.abs(spare) > 0.0005 ? `${spare.toFixed(4)}em` : "";
    // An opening or closing column is seen through a slot as wide as the room it has, never over its neighbors.
    wheel.el.style.clipPath = open < 1 ? `inset(-1em ${(-spare).toFixed(4)}em)` : "";
    wheel.el.style.opacity = open < 1 ? (open * open).toFixed(3) : "";
  };

  const loop = createLoop((seconds) => {
    if (!options) return false;
    const damping = 1 - options.bounce * 0.8;
    const stiffness = (damping > 0.9 ? 7.5 : 5.3 / damping) / options.settle;
    let moving = false;
    for (const wheel of wheels.values()) {
      wheel.wait -= seconds;
      if (wheel.wait > 0) {
        moving = true;
        continue;
      }
      const turned = stepSpring(wheel.at, wheel.speed, wheel.goal, stiffness, damping, seconds);
      const opened = stepSpring(wheel.open, wheel.openSpeed, wheel.openGoal, 7.5 / options.settle, 1, seconds);
      const landed = Math.abs(turned.pos - wheel.goal) < 0.004 && Math.abs(turned.vel) < 0.06;
      const sized = Math.abs(opened.pos - wheel.openGoal) < 0.004;
      wheel.at = landed ? wheel.goal : turned.pos;
      wheel.speed = landed ? 0 : turned.vel;
      wheel.open = sized ? wheel.openGoal : opened.pos;
      wheel.openSpeed = sized ? 0 : opened.vel;
      moving ||= !landed || !sized;
      paint(wheel, options);
    }
    if (!moving) rest();
    return moving;
  });

  const dress = (wheel: Wheel) => {
    const slot = wheel.el.querySelector(".vlp-counter-slot");
    if (wheel.digit === null || !slot) return;
    wheel.el.setAttribute("data-rolling", "");
    const drum = document.createElement("span");
    drum.className = "vlp-counter-wheel";
    wheel.cells = [0, 1, 2].map(() => {
      const cell = document.createElement("span");
      cell.className = "vlp-counter-cell";
      drum.append(cell);
      return cell;
    });
    slot.append(drum);
    wheel.drum = drum;
  };

  /** Natural widths, read in one go before anything is written. */
  const measure = (o: WheelOptions) => {
    let widths: number[] | null = null;
    const slot = o.tabular ? null : root.querySelector(".vlp-counter-slot");
    if (slot) {
      const probes = o.reading.numerals.map((numeral) => {
        const probe = document.createElement("span");
        probe.className = "vlp-counter-probe";
        probe.textContent = numeral;
        slot.append(probe);
        return probe;
      });
      widths = probes.map(widthIn);
      for (const probe of probes) probe.remove();
    }
    for (const wheel of wheels.values()) {
      wheel.width = widthIn(wheel.el);
      wheel.widths = wheel.digit === null ? null : widths;
    }
  };

  const wheelAt = (el: HTMLElement, digit: number | null, open: number): Wheel => ({
    el, digit, at: digit ?? 0, speed: 0, goal: digit ?? 0, wait: 0, open, openSpeed: 0, openGoal: 1,
    width: 0, widths: null, drum: null, cells: [],
  });

  const setOff = (o: WheelOptions) => {
    if (wheels.size === 0) return;
    for (const wheel of wheels.values()) if (!wheel.drum) dress(wheel);
    measure(o);
    for (const wheel of wheels.values()) paint(wheel, o);
    loop.wake();
  };

  const elements = () => {
    const found = new Map<string, HTMLElement>();
    for (const el of root.querySelectorAll<HTMLElement>("[data-piece]")) found.set(el.dataset.piece ?? "", el);
    return found;
  };

  /** The wheel for a piece as it stood before the change: moving, resting, or not there yet. */
  const wheelFor = (piece: Piece, el: HTMLElement, was: Piece | undefined): Wheel => {
    const known = wheels.get(piece.key);
    if (!known) return wheelAt(el, piece.digit === null ? null : (was?.digit ?? 0), was ? 1 : 0);
    if (known.el !== el) {
      undress(known);
      Object.assign(known, { el, drum: null });
    }
    return known;
  };

  /** Point a wheel at its new numeral; one on its way out goes back to zero as it closes. */
  const head = (wheel: Wheel, digit: number, way: Direction) => {
    const leaving = wheel.openGoal === 0;
    const numeral = leaving ? 0 : digit;
    if (wrap(wheel.goal) !== numeral) wheel.goal = placeFor(wheel.at, numeral, leaving ? "down" : way);
    wheel.digit = digit;
  };

  const isDone = (wheel: Wheel) => wheel.goal === wheel.at && wheel.speed === 0 && wheel.open === wheel.openGoal;

  const drop = (key: string) => {
    const wheel = wheels.get(key);
    if (wheel) undress(wheel);
    wheels.delete(key);
  };

  const roll = (from: Reading, o: WheelOptions) => {
    const found = elements();
    const old = new Map(from.pieces.map((piece) => [piece.key, piece]));
    const staying = new Set(o.reading.pieces.map((piece) => piece.key));
    const grown = Math.abs(o.reading.value) - Math.abs(from.value);
    const auto = grown > 0 ? "up" : grown < 0 ? "down" : "shortest";
    const way = o.direction === "auto" ? auto : o.direction;
    let started = 0;
    for (const piece of o.pieces) {
      const el = found.get(piece.key);
      if (!el) continue;
      const was = old.get(piece.key);
      const entering = !was && !wheels.has(piece.key);
      const wheel = wheelFor(piece, el, was);
      wheel.openGoal = staying.has(piece.key) ? 1 : 0;
      if (piece.digit !== null) head(wheel, piece.digit, entering ? "up" : way);
      if (isDone(wheel)) {
        drop(piece.key);
        continue;
      }
      // A wheel already turning goes straight on; only a resting one waits its turn.
      if (!wheels.has(piece.key)) wheel.wait = Math.min(started, MOST_STAGGERED) * o.stagger;
      wheels.set(piece.key, wheel);
      if (piece.digit !== null) started += 1;
    }
    for (const key of [...wheels.keys()]) if (!found.has(key)) drop(key);
    if (wheels.size === 0) rest();
    else setOff(o);
  };

  /** The first good look at the number: once, every wheel goes all the way round. */
  const look = () => {
    if (!options || viewed || !visible || ratio < 0.5) return;
    viewed = true;
    if (!options.spin || options.still || wheels.size > 0) return;
    const found = elements();
    let started = 0;
    for (const { key, digit } of options.pieces) {
      const el = found.get(key);
      if (digit === null || !el) continue;
      const wheel = wheelAt(el, digit, 1);
      wheel.goal += options.direction === "down" ? -TURN : TURN;
      wheel.wait = Math.min(started++, MOST_STAGGERED) * options.stagger;
      wheels.set(key, wheel);
    }
    setOff(options);
  };

  const undo = [
    watchVisible(root, (seen, share) => {
      visible = seen;
      ratio = share;
      if (!seen && wheels.size > 0) rest();
      look();
    }),
  ];

  return {
    update(next) {
      const before = options;
      options = next;
      const changed = before !== null && before.reading !== next.reading;
      if (next.still || !visible) {
        rest();
      } else if (changed) roll(before.reading, next);
      else if (!before) rest();
      look();
    },
    stop() {
      undoAll(undo);
      if (options) options = { ...options, onRest: () => {} };
      rest();
    },
  };
}

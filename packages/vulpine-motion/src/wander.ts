// Where Spotlight's idle light goes: from stop to stop inside the card, each stop drawn from a small seeded generator.
type Place = { x: number; y: number };

/** Seconds from one stop to the next. */
const LEG = 6.5;
/** Stops keep this far from the card's edges, as a share of its size. The curve swings past them by a tenth at most. */
const MARGIN = 0.16;
const PRIME = 2 ** 31 - 1;

/** Answers with the light's place, 0 to 1 across and down the card, after each further step of time. */
export function createWander(seed: number): (seconds: number) => Place {
  let state = 1 + (Math.abs(Math.trunc(seed)) % (PRIME - 1));
  const random = () => {
    state = (state * 48_271) % PRIME;
    return state / PRIME;
  };
  for (let i = 0; i < 4; i += 1) random(); // neighboring seeds start out alike

  // Each axis moves on by 0.3 to 0.7 of the card and wraps, so a stop is never close to the one before it.
  const stop = { x: random(), y: random() };
  const nextStop = (): Place => {
    stop.x = (stop.x + 0.3 + 0.4 * random()) % 1;
    stop.y = (stop.y + 0.3 + 0.4 * random()) % 1;
    const inside = (share: number) => MARGIN + share * (1 - 2 * MARGIN);
    return { x: inside(stop.x), y: inside(stop.y) };
  };

  let past = nextStop();
  let from = nextStop();
  let to = nextStop();
  let after = nextStop();
  let along = 0;

  /** At a stop the light moves parallel to the line between that stop's neighbors, so both legs agree on its speed. */
  const between = (axis: "x" | "y") => {
    const leaving = (to[axis] - past[axis]) / 2;
    const arriving = (after[axis] - from[axis]) / 2;
    const gap = to[axis] - from[axis];
    const bend = 3 * gap - 2 * leaving - arriving;
    const twist = leaving + arriving - 2 * gap;
    return from[axis] + along * (leaving + along * (bend + along * twist));
  };

  return (seconds) => {
    along += seconds / LEG;
    while (along >= 1) {
      along -= 1;
      [past, from, to, after] = [from, to, after, nextStop()];
    }
    return { x: between("x"), y: between("y") };
  };
}

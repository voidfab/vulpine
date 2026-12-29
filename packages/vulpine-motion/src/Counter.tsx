// An odometer number. React draws the formatted value as text; counterWheels.ts turns the digits when it changes.
import { isValidElement, useCallback, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { isPlainObj, stripLoneSurrogates } from "./clamp";
import { readNumber, readOptions, readValue, withLeaving, type Piece, type Reading } from "./counterReading";
import { startWheels, type Direction, type WheelOptions } from "./counterWheels";
import { useReducedMotion } from "./reducedMotion";
import { useEngine } from "./stage";
import { cssColor, cssLength, flag, num, oneOf } from "./values";

export type CounterProps = {
  value?: number;
  locale?: string | string[];
  format?: Intl.NumberFormatOptions;
  /** Fixed decimal places, 0 to 20. */
  decimals?: number;
  /** Zero padding, 1 to 20 integer digits. */
  minDigits?: number;
  before?: ReactNode;
  after?: ReactNode;
  /** Replaces the whole spoken reading. */
  label?: string;
  size?: number | string;
  weight?: number | string;
  color?: string;
  /** Extra pixels between digits. */
  gap?: number;
  /** Extra pixels of digit height. */
  extraHeight?: number;
  /** Equal-width digits. */
  tabular?: boolean;
  digitStyle?: CSSProperties;
  direction?: Direction;
  /** Seconds, 0.1 to 5. */
  settle?: number;
  /** 0 none to 1 clearly bouncy. */
  bounce?: number;
  /** Seconds between one wheel starting and the next, 0 to 0.5. */
  stagger?: number;
  smear?: boolean;
  /** One full turn the first time the number is seen. */
  spin?: boolean;
  /** Depth of the soft top and bottom edge in em, 0 to 0.5. */
  dissolve?: number;
  reducedMotion?: boolean;
  className?: string;
  style?: CSSProperties;
};

/** The words in host content, as far as they can be read without rendering it. */
function wordsIn(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(wordsIn).join("");
  return isValidElement<{ children?: ReactNode }>(node) ? wordsIn(node.props.children) : "";
}

const clean = (node: ReactNode): ReactNode => (typeof node === "string" ? stripLoneSurrogates(node) : node);

function cssWeight(value: unknown): number | string | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? num(value, 1, 1000, 400) : undefined;
  return typeof value === "string" && /^(?:normal|bold|bolder|lighter|\d{1,4})$/.test(value) ? value : undefined;
}

function PieceView({ piece, numerals, digitStyle }: { piece: Piece; numerals: string; digitStyle?: CSSProperties }) {
  if (piece.digit === null) {
    return (
      <span className="vlp-counter-piece vlp-counter-mark" data-piece={piece.key}>
        {piece.text}
      </span>
    );
  }
  return (
    <span className="vlp-counter-piece" data-piece={piece.key}>
      <span className="vlp-counter-digit" style={digitStyle}>
        <span className="vlp-counter-slot" data-numerals={numerals}>
          <span className="vlp-counter-ghost">{piece.text}</span>
        </span>
      </span>
    </span>
  );
}

export function Counter(props: CounterProps) {
  const still = useReducedMotion(props.reducedMotion);
  const value = readValue(props.value);
  const options = readOptions(props.locale, props.format, props.decimals, props.minDigits);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `memo` is the options, spelled out
  const reading = useMemo(() => readNumber(value, options), [value, options.memo]);

  // Digits on their way out stay in the picture until the wheels come to rest.
  const [shown, setShown] = useState({ reading, pieces: reading.pieces });
  let pieces = shown.pieces;
  if (shown.reading !== reading) {
    pieces = withLeaving(shown.pieces, reading.pieces);
    setShown({ reading, pieces });
  }
  // The reading comes from the engine: an updater function here would be handed the state from before `setShown` above.
  const onRest = useCallback((rested: Reading) => setShown({ reading: rested, pieces: rested.pieces }), []);

  const tabular = flag(props.tabular, true);
  const ref = useEngine<HTMLSpanElement, WheelOptions>(startWheels, {
    reading,
    pieces,
    direction: oneOf(props.direction, ["auto", "up", "down", "shortest"]),
    settle: num(props.settle, 0.1, 5, 0.65),
    bounce: num(props.bounce, 0, 1, 0.35),
    stagger: num(props.stagger, 0, 0.5, 0.04),
    smear: flag(props.smear, true),
    spin: flag(props.spin, true),
    tabular,
    still,
    onRest,
  });

  const look: CSSProperties & Record<`--${string}`, string | number> = { ...props.style };
  const set = (name: `--${string}`, given: string | number | undefined) => {
    if (given !== undefined) look[name] = given;
  };
  const pixels = (given: unknown) => (typeof given === "number" ? cssLength(num(given, 0, 1000, 0)) : undefined);
  set("--vlp-counter-size", cssLength(props.size));
  set("--vlp-counter-weight", cssWeight(props.weight));
  set("--vlp-counter-color", cssColor(props.color));
  set("--vlp-counter-gap", pixels(props.gap));
  set("--vlp-counter-extra", pixels(props.extraHeight));
  set("--vlp-counter-dissolve", props.dissolve === undefined ? undefined : `${num(props.dissolve, 0, 0.5, 0.22)}em`);

  const digitStyle = isPlainObj(props.digitStyle) ? { ...props.digitStyle } : undefined;
  const label =
    typeof props.label === "string" ? props.label : `${wordsIn(props.before)}${reading.text}${wordsIn(props.after)}`;
  const isCore = (piece: Piece) => piece.core;
  const from = pieces.findIndex(isCore);
  const to = pieces.length - [...pieces].reverse().findIndex(isCore);
  const numerals = reading.numerals.join("\n");
  const draw = (some: readonly Piece[]) =>
    some.map((piece) => <PieceView key={piece.key} piece={piece} numerals={numerals} digitStyle={digitStyle} />);
  return (
    <span
      ref={ref}
      className={`vlp-counter ${props.className ?? ""}`.trim()}
      style={look}
      data-tabular={tabular ? "" : undefined}
    >
      <span className="vlp-counter-label">{stripLoneSurrogates(label)}</span>
      <span className="vlp-counter-face" aria-hidden="true">
        {clean(props.before)}
        <span className="vlp-counter-number" dir={reading.dir}>
          {draw(pieces.slice(0, from))}
          <span className="vlp-counter-number" dir="ltr">
            {draw(pieces.slice(from, to))}
          </span>
          {draw(pieces.slice(to))}
        </span>
        {clean(props.after)}
      </span>
    </span>
  );
}

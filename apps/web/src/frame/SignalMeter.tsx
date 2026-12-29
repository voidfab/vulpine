const ROWS = 9;
const ROW_STEP = 22;
const BAR_HEIGHT = 14;
const BAR_LEFT = 34;
const SHORTEST = 90;
const LONGEST = 350;
const SLANT = 6;

/** The meter's rows, loudest at the top: each bar is shorter than the one above by an even curve, its end cut on a slant. */
const BARS = Array.from({ length: ROWS }, (_, row) => {
  const top = 30 + row * ROW_STEP;
  const bottom = top + BAR_HEIGHT;
  const loudness = 1 - row / (ROWS - 1);
  const right = BAR_LEFT + SHORTEST + Math.round((LONGEST - SHORTEST) * loudness ** 2);
  return { top, points: `${BAR_LEFT},${top} ${right},${top} ${right - SLANT},${bottom} ${BAR_LEFT},${bottom}` };
});

export function SignalMeter({ level }: { level: number }) {
  const safeLevel = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
  const litFrom = Math.floor((1 - safeLevel) * ROWS);
  return <svg className="meter" viewBox="0 0 400 230" aria-label="Signal meter">
    <text x={BAR_LEFT} y="20" className="meterLabel">LEVEL</text>
    {BARS.map(({ top, points }, row) => <g key={top} className={row >= litFrom ? 'lit' : 'dim'}>
      <circle cx="16" cy={top + BAR_HEIGHT / 2} r="5" />
      <polygon points={points} />
    </g>)}
  </svg>;
}

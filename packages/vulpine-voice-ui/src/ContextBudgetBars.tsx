import type { CSSProperties } from 'react';
import { contextBudgetBars, type ContextBudgetId } from './budget';

type BudgetFillStyle = CSSProperties & { '--fill': string };

const BUDGET_LABELS: Readonly<Record<ContextBudgetId, string>> = Object.freeze({
  tts: 'Speech budget',
  conv: 'Conversation budget',
  thoughts: 'Thoughts budget',
});

export type ContextBudgetBarsProps = {
  tts?: number;
  conv?: number;
  thoughts?: number;
  className?: string;
};

function finiteFill(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return value >= 1 ? 1 : value;
}

export function ContextBudgetBars({ tts, conv, thoughts, className }: ContextBudgetBarsProps) {
  const bars = contextBudgetBars({ tts, conv, thoughts });
  return (
    <ul className={className} data-chrome="context-budget" aria-label="Context budget">
      {bars.map((bar) => {
        const fill = finiteFill(bar.fill);
        const percent = Math.round(fill * 100);
        const fillStyle: BudgetFillStyle = { '--fill': String(fill) };
        return (
          <li
            key={bar.id}
            data-budget={bar.id}
            data-fill={fill.toFixed(2)}
            data-percent={String(percent)}
            aria-label={`${BUDGET_LABELS[bar.id]}: ${percent}%`}
            style={fillStyle}
          >
            {bar.id}
          </li>
        );
      })}
    </ul>
  );
}

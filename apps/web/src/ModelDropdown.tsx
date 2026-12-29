import { useEffect, useMemo, useRef, useState } from 'react';
import { cleanDisplayText } from './displaySanitize';

type ModelOption = { raw: string; label: string };

function fuzzyScore(option: string, query: string): number {
  const needle = query.trim().toLowerCase();
  const haystack = option.toLowerCase();
  if (!needle) return 0;
  if (haystack === needle) return 10_000;
  if (haystack.includes(needle)) return 5_000 - haystack.indexOf(needle);
  let score = 0;
  let cursor = 0;
  for (const char of needle) {
    const found = haystack.indexOf(char, cursor);
    if (found < 0) return -1;
    score += Math.max(1, 80 - (found - cursor));
    cursor = found + 1;
  }
  return score;
}

function fuzzyFilter(options: ModelOption[], query: string) {
  return options
    .map((option, index) => ({ option, index, score: fuzzyScore(option.label, query) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.option);
}

/**
 * The one word for the brain's model while the gateway names none. The model control (the
 * Session tab) and Diagnostics → Runtime all read it from here, so one
 * state never shows two words ("unknown" beside "gateway default").
 */
export function modelWord(model: string | null | undefined): string {
  const clean = model ? cleanDisplayText(model) : '';
  return clean || 'gateway default';
}

export function ModelDropdown({ value, models, onChange }: { value: string; models: string[]; onChange: (model: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const allOptions = useMemo<ModelOption[]>(() => {
    const unique = [...new Set([value, ...models].filter(Boolean))];
    return unique.map((raw) => ({ raw, label: cleanDisplayText(raw) })).filter((entry) => entry.label.length > 0);
  }, [models, value]);
  const options = useMemo(() => fuzzyFilter(allOptions, query), [allOptions, query]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  function choose(model: string) {
    onChange(model);
    setOpen(false);
    setQuery('');
    rootRef.current?.querySelector<HTMLButtonElement>('.modelDropdownButton')?.focus();
  }

  // a dead control says why: no model list until the gateway sends one
  const label = modelWord(value);
  const dead = allOptions.length === 0;
  return <div className="modelDropdown" ref={rootRef}>
    <button className="modelDropdownButton" type="button" disabled={dead} onClick={() => setOpen((next) => !next)} title={dead ? `${label}: the gateway has not listed its models` : label}>
      <span>{label}</span><span className="modelDropdownCaret">▾</span>
    </button>
    {open && <div className="modelDropdownMenu">
      <input
        className="modelDropdownSearch"
        autoFocus
        value={query}
        placeholder="filter models"
        onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            rootRef.current?.querySelector<HTMLButtonElement>('.modelDropdownButton')?.focus();
          }
          if (event.key === 'Enter' && options[0]) {
            // The trigger takes focus on selection; don't let this Enter activate it again.
            event.preventDefault();
            choose(options[0].raw);
          }
        }}
      />
      <div className="modelDropdownList" role="listbox" aria-label="Pi models">
        {options.map((model) => <button
          key={model.raw}
          type="button"
          role="option"
          aria-selected={model.raw === value}
          className={model.raw === value ? 'selected' : ''}
          onClick={() => choose(model.raw)}
        >{model.label}</button>)}
        {!options.length && <div className="modelDropdownEmpty">no matches</div>}
      </div>
    </div>}
  </div>;
}

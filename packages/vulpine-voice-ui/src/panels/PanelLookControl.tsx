// The labeled **Panel look** control:
// three radio pills, Graphite (the default), Field kit and Porcelain. Controlled: the host keeps the choice (Vigil's
// showcase gallery now; Vigil's options drawer with the conversation log).
import { useId, type ReactElement } from 'react';
import { isPanelLook, PANEL_LOOK_WORDS, PANEL_LOOKS, type PanelLook } from '@voidfab/vulpine-voice-ui-state';
import { sanitizeUiText } from '../textSanitize';

export type PanelLookControlProps = {
  value: PanelLook;
  onChange: (look: PanelLook) => void;
  /** The radio group's name (two controls on one page need two names). */
  name?: string;
};

export function PanelLookControl({ value, onChange, name = 'panel-look' }: PanelLookControlProps): ReactElement {
  const labelId = useId();
  const safeName = sanitizeUiText(name, true).trim() || 'panel-look';
  const selected = isPanelLook(value) ? value : undefined;
  return <div className="pnlLookControl" role="radiogroup" aria-labelledby={labelId}>
    <span className="pnlLookLabel" id={labelId}>Panel look</span>
    <span className="pnlLookOptions">
      {PANEL_LOOKS.map((look) => <label key={look} className="pnlLookOption" data-look={look} data-on={look === selected ? 'true' : undefined}>
        <input
          type="radio"
          name={safeName}
          value={look}
          checked={look === selected}
          onChange={() => {
            if (typeof onChange === 'function') onChange(look);
          }}
        />
        <span>{PANEL_LOOK_WORDS[look]}</span>
      </label>)}
    </span>
  </div>;
}

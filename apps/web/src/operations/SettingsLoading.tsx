import { useModalScope } from '../useModalScope';
import './settingsLoading.css';

/** The download state keeps the same keyboard ownership as the loaded settings. */
export function SettingsLoading({ onClose, presentation = 'legacy' }: {
  onClose: () => void;
  presentation?: 'minimal' | 'legacy';
}) {
  const dialogRef = useModalScope(onClose);
  const minimal = presentation === 'minimal';
  const title = minimal ? 'Settings' : 'Operations';
  return <section ref={dialogRef} className={minimal ? 'minimalLoadingOverlay' : 'operationsOverlay'} role="dialog" aria-modal="true" aria-label={`Loading ${title}`}>
    <div className={minimal ? 'minimalLoadingDialog' : 'operationsModal'}><header><h2>{title}</h2><button type="button" onClick={onClose}>{minimal ? 'Close' : 'close'}</button></header><p role="status">{minimal ? 'Loading settings…' : 'Loading Operations…'}</p></div>
  </section>;
}

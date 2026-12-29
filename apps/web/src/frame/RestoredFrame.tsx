import { cleanDisplayText } from '../displaySanitize';
import { PortraitScreen } from '../portrait/PortraitScreen';
import { SignalMeter } from './SignalMeter';
import { errorLine, noticeLine, lastLines, LinkLamp, ObservingChip, plainLine, SoftKey, useFreshPeek } from './parts';
import type { VigilFrameProps } from './types';

/**
 * Restored: the radio call, finished. Subtitles instead
 * of a log, the frequency as the persona picker, a blocked pane rings the
 * call, and the debug strip lives in Operations.
 */
export function RestoredFrame(props: VigilFrameProps) {
  const { session: vigil, chrome, support, operator, plugins, tick, reducedMotion } = props;
  const receipt = useFreshPeek(plugins.receipts);
  const ringing = plugins.herdr.count > 0;
  const lines = lastLines(props.dialogLines, 2);
  const error = errorLine(vigil.error);
  const notice = noticeLine(vigil);
  const supportName = cleanDisplayText(support.name);
  const operatorName = cleanDisplayText(operator.name);
  const frequency = cleanDisplayText(props.frequency);
  const incomingCall = cleanDisplayText(plugins.herdr.line);
  const liveCaption = cleanDisplayText(vigil.liveCaption);
  return <section className="cframe restored" aria-label="Vigil, restored frame" data-presentation={chrome.presentation}>
    <div className="rsTop">
      <figure className="rsPort">
        <PortraitScreen reading={support} role="support" tick={tick} reducedMotion={reducedMotion} />
        <figcaption>{supportName.toUpperCase()}</figcaption>
      </figure>
      <div className="rsMid">
        {ringing && <button type="button" className="rsCall" onClick={props.openOperations}>◂ INCOMING CALL{incomingCall ? ` · ${incomingCall.toUpperCase()}` : ''} ▸</button>}
        <div className="rsDial">
          <SignalMeter level={reducedMotion ? 0 : Math.max(chrome.inputLevel, chrome.outputLevel, 0.2)} />
          <button type="button" className="rsFreq" onClick={props.openMemory} title="Tune to another persona">{frequency}</button>
        </div>
        <div className="rsKeys">
          <SoftKey label="memory" onClick={props.openMemory} />
          <SoftKey label="call" onClick={vigil.placeCall} hot={ringing} echo={vigil.connected} />
          <SoftKey label="end" onClick={vigil.interrupt} echo={vigil.connected} />
        </div>
      </div>
      <figure className="rsPort">
        <PortraitScreen reading={operator} role="operator" tick={tick} reducedMotion={reducedMotion} />
        <figcaption>{operatorName.toUpperCase()}</figcaption>
      </figure>
    </div>
    <div className="rsSub" aria-live="polite">
      <ObservingChip session={vigil} />
      {error && <p className="err" role="alert">{error}</p>}
      {notice && <p className="sys notice" role="status">▸ {notice.toUpperCase()}</p>}
      {receipt && <p className="sys">▸ {receipt.toUpperCase()}</p>}
      {lines.map((line, index) => <p key={`${line.at}-${index}`} className={line.speaker === 'You' ? 'you' : 'them'}>{plainLine(line.text)}</p>)}
      {liveCaption && <p className="you live">{liveCaption}</p>}
      {!lines.length && !liveCaption && !receipt && !error && !notice && <p className="sys">{chrome.presentation === 'listening' ? '· · · LISTENING · · ·' : 'PRESS CALL OR JUST SPEAK'}</p>}
    </div>
    <LinkLamp connected={vigil.connected} className="frameLink" />
    <nav className="frameCorner" aria-label="Vigil tools">
      <SoftKey label="transcript" onClick={props.openTranscript} title="The whole conversation" />
      <SoftKey label="ops" onClick={props.openOperations} />
    </nav>
  </section>;
}

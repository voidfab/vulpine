import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import { MOODS } from '@voidfab/vulpine-voice-client/presentation';
import '../styles.css';
import '../frames.css';
import './showcase.css';
import { vigilRuntimeConfig } from '../services/gatewayClient';
import { avatarFaceMap, operatorFace, supportFaceFor } from '../portrait/faces';
import { VIGIL_FRAMES } from '../frame/registry';
import { VIGIL_FRAME_IDS, type VigilFrameId, type VigilFrameProps } from '../frame/types';
import { MemoryPicker } from '../memory/MemoryPicker';
import { OperationsPanel, type OperationsTab } from '../operations/OperationsPanel';
import { PortraitScreen } from '../portrait/PortraitScreen';
import { TranscriptDrawer } from '../TranscriptDrawer';
import type { VoiceSessionPhase } from '../voiceChrome';
import { panelLabel, panelLabelChars, parseShowcaseFocus } from './switches';
import { rigReport } from '../portrait/rig';
import { useShowcaseEffects } from './effects';
import { useShowcaseLive2D } from '../live2d/showcaseLive2D';
import { ErrorBoundary } from '../ErrorBoundary';
import { safeWallNowMs } from '../safeClock';
import { scriptedCall, showcaseStations } from './scripted';
import { FrameNav, RigNav, ShowcaseBar } from './bar';
import { StageGrid } from './StageGrid';
import { RenderPanel } from '../render/RenderPanel';
import { SAMPLE_RENDERS } from '../render/samples';
import { declaredRenderKinds } from '../render/registry';
import { PanelGallery } from './PanelGallery';
import { useShowcaseClipRig, useShowcaseControls, useShowcasePlayback } from './useShowcaseState';

const PHASES: readonly VoiceSessionPhase[] = ['idle', 'listening', 'armed', 'thinking', 'speaking', 'error'];
const noop = () => {};
const CHARACTERS = showcaseStations([...avatarFaceMap.keys()]);
const faceOf = (id: string) => supportFaceFor(id, CHARACTERS);

type ShowcaseFocus = VigilFrameId | 'all' | 'panels';
type ShowcaseOverlay = 'ops' | 'memory' | 'transcript' | null;

function ShowcasePhaseNav({ auto, phase, onPin, onToggleAuto }: {
  auto: boolean;
  phase: VoiceSessionPhase;
  onPin: (p: VoiceSessionPhase) => void;
  onToggleAuto: () => void;
}) {
  return <nav aria-label="Phase">
    {PHASES.map((p) => <button key={p} className={!auto && phase === p ? 'on' : ''} onClick={() => onPin(p)}>{p}</button>)}
    <button className={auto ? 'on' : ''} onClick={onToggleAuto}>auto</button>
  </nav>;
}

function ShowcaseEventNav({ herdrCount, mood, renderIndex, focus, declared, panelBtnStyle, onTune, onToggleHerdr, onReceipt, onMood, onOpenOps, onOpenMemory, onCycleRender, onTogglePanels }: {
  herdrCount: number;
  mood: string;
  renderIndex: number;
  focus: ShowcaseFocus;
  declared: readonly string[];
  panelBtnStyle: CSSProperties;
  onTune: () => void;
  onToggleHerdr: () => void;
  onReceipt: () => void;
  onMood: (mood: string) => void;
  onOpenOps: () => void;
  onOpenMemory: () => void;
  onCycleRender: () => void;
  onTogglePanels: () => void;
}) {
  const activeKind = renderIndex >= 0 ? SAMPLE_RENDERS[renderIndex]!.kind : null;
  return <nav aria-label="Events">
    <button onClick={onTune}>tune</button>
    <button onClick={onToggleHerdr}>{herdrCount ? 'clear pane' : 'pane blocks'}</button>
    <button onClick={onReceipt}>work settles</button>
    <select value={mood} onChange={(event) => onMood(event.currentTarget.value)} aria-label="Mood">{MOODS.map((m) => <option key={m}>{m}</option>)}</select>
    <button onClick={onOpenOps}>operations</button>
    <button onClick={onOpenMemory}>memory</button>
    <button className={renderIndex >= 0 ? 'scPanel on' : 'scPanel'} style={panelBtnStyle} onClick={onCycleRender} title={`declared: ${declared.join(', ')}`}>
      {panelLabel(activeKind, declared)}
    </button>
    <button className={focus === 'panels' ? 'scGallery on' : 'scGallery'} onClick={onTogglePanels} title="the Panels gallery: every card.v1 block, with the Panel look control">panels</button>
  </nav>;
}

function ShowcaseOverlays({ overlay, opsTab, focus, mood, props, session, chrome, plugins, onClose, onSelectCharacter, onSelectFrame, onPinMood }: {
  overlay: ShowcaseOverlay;
  opsTab: OperationsTab;
  focus: ShowcaseFocus;
  mood: string;
  props: VigilFrameProps;
  session: VigilFrameProps['session'];
  chrome: VigilFrameProps['chrome'];
  plugins: VigilFrameProps['plugins'];
  onClose: () => void;
  onSelectCharacter: (id: string) => void;
  onSelectFrame: (choice: VigilFrameId | 'auto') => void;
  onPinMood: (next: string) => void;
}) {
  const singleFrame = focus === 'all' || focus === 'panels' ? null : focus;
  return <>
    {overlay === 'transcript' && <ErrorBoundary name="Transcript" overlay onClose={onClose}>
      <TranscriptDrawer lines={props.dialogLines} liveCaption={session.liveCaption} onCopy={noop} onClose={onClose} />
    </ErrorBoundary>}
    {overlay === 'memory' && <ErrorBoundary name="Memory" overlay onClose={onClose}>
      <MemoryPicker characters={CHARACTERS} current={session.supportCharacter} faceOf={faceOf} onCursor={noop} onSelect={onSelectCharacter} onClose={onClose} />
    </ErrorBoundary>}
    {overlay === 'ops' && <ErrorBoundary name="Operations" overlay onClose={onClose}>
      <OperationsPanel
        session={session}
        runtime={vigilRuntimeConfig}
        chrome={chrome}
        plugins={plugins}
        mirror={<Mirror props={props} />}
        initialTab={opsTab}
        frameChoice={singleFrame ?? 'auto'}
        activeFrame={singleFrame ?? 'restored'}
        onChooseFrame={onSelectFrame}
        pinnedMood=""
        shownMood={mood}
        onPinMood={onPinMood}
        onCopyTranscript={noop}
        onCopyDiagnostics={noop}
        onClose={onClose}
      />
    </ErrorBoundary>}
  </>;
}

export function Showcase() {
  const [focus, setFocus] = useState<ShowcaseFocus>(() => parseShowcaseFocus(location.hash, VIGIL_FRAME_IDS));
  const [mood, setMood] = useState('wry');
  const [overlay, setOverlay] = useState<ShowcaseOverlay>(null);
  const [opsTab, setOpsTab] = useState<OperationsTab>('look');
  const [renderIndex, setRenderIndex] = useState(-1);

  const openOps = (tab: OperationsTab) => { setOpsTab(tab); setOverlay('ops'); };
  const close = () => setOverlay(null);

  const playback = useShowcasePlayback(CHARACTERS.length);
  const { clipRig, rigNote, roamNow, setRoamNow } = useShowcaseClipRig();
  const { controls, controlHandlers, toolReading, rigActions } = useShowcaseControls(playback.pin, roamNow, setRoamNow);
  const live2d = useShowcaseLive2D(location.search, location.origin, playback.phase);
  const effects = useShowcaseEffects();

  const declared = useMemo(() => declaredRenderKinds(location.search), []);
  const panelChars = useMemo(() => panelLabelChars(SAMPLE_RENDERS.map((sample) => sample.kind), declared), [declared]);
  useEffect(() => { location.hash = focus === 'all' ? '' : focus; }, [focus]);

  const rig = live2d.rig ?? clipRig;
  const report = rig ? rigReport(rig) : null;
  const { session, chrome, props } = scriptedCall({
    phase: playback.phase,
    progress: playback.progress,
    level: playback.level,
    history: playback.history,
    stations: CHARACTERS,
    station: playback.station,
    tuning: playback.tuning,
    mood,
    tick: playback.tick,
    plugins: playback.plugins,
    supportFace: faceOf,
    operatorFace,
    nowMs: safeWallNowMs(),
    support: { tool: toolReading.tone, activity: toolReading.activity, ...(rig ? { rig } : {}), ...(effects.effect ? { effect: effects.effect } : {}) },
    operator: effects.operator,
    controls,
  }, {
    ...controlHandlers,
    switchCharacter: (id) => playback.tuneTo(CHARACTERS.findIndex((c) => c.id === id)),
    openMemory: () => setOverlay('memory'),
    openOperations: () => openOps('look'),
    openTranscript: () => setOverlay('transcript'),
    openVoice: () => openOps('voice'),
  });

  const frames = focus === 'all' ? VIGIL_FRAMES : VIGIL_FRAMES.filter((frame) => frame.id === focus);
  // SAFETY: CSS custom property --chars extends React CSSProperties inline style
  const panelBtnStyle = { '--chars': panelChars } as CSSProperties;
  const cycleRender = () => setRenderIndex((i) => (i + 1 >= SAMPLE_RENDERS.length ? -1 : i + 1));
  const togglePanels = () => setFocus((current) => (current === 'panels' ? 'all' : 'panels'));
  const selectCharacter = (id: string) => {
    playback.tuneTo(CHARACTERS.findIndex((c) => c.id === id));
    close();
  };
  const selectFrame = (choice: VigilFrameId | 'auto') => {
    if (choice !== 'auto') setFocus(choice);
    close();
  };
  const pinMood = (next: string) => {
    if (next) setMood(next);
  };

  return <div className="scPage">
    <ShowcaseBar
      title="Vigil frames"
      collapseOn={focus}
      always={<>
        <FrameNav frames={VIGIL_FRAMES} value={focus} onChange={setFocus} />
        <ShowcasePhaseNav auto={playback.auto} phase={playback.phase} onPin={playback.pin} onToggleAuto={playback.toggleAuto} />
      </>}
      more={<>
        {effects.bar}
        <ShowcaseEventNav
          herdrCount={playback.herdrCount}
          mood={mood}
          renderIndex={renderIndex}
          focus={focus}
          declared={declared}
          panelBtnStyle={panelBtnStyle}
          onTune={playback.tune}
          onToggleHerdr={playback.toggleHerdr}
          onReceipt={playback.addReceipt}
          onMood={setMood}
          onOpenOps={() => openOps('look')}
          onOpenMemory={() => setOverlay('memory')}
          onCycleRender={cycleRender}
          onTogglePanels={togglePanels}
        />
        {report && <RigNav report={report} note={live2d.rig ? live2d.note : rigNote} roaming={roamNow} actions={rigActions} />}
        {effects.meters}
      </>}
    />
    <ErrorBoundary name="Render panel" onClose={() => setRenderIndex(-1)}>
      <RenderPanel frame={renderIndex >= 0 ? SAMPLE_RENDERS[renderIndex]! : null} onDismiss={() => setRenderIndex(-1)} />
    </ErrorBoundary>
    {focus === 'panels'
      ? <ErrorBoundary name="Panels"><PanelGallery /></ErrorBoundary>
      : <StageGrid view={focus === 'all' ? 'all' : 'single'} frames={frames} props={props} />}
    <ShowcaseOverlays
      overlay={overlay}
      opsTab={opsTab}
      focus={focus}
      mood={mood}
      props={props}
      session={session}
      chrome={chrome}
      plugins={playback.plugins}
      onClose={close}
      onSelectCharacter={selectCharacter}
      onSelectFrame={selectFrame}
      onPinMood={pinMood}
    />
  </div>;
}

/** The dressing room's mirror: the two portraits as the frames draw them (the live page's mirror). */
function Mirror({ props }: { props: VigilFrameProps }) {
  return <>
    <PortraitScreen reading={props.support} role="support" tick={props.tick} reducedMotion={props.reducedMotion} className="mirrorFace" />
    <PortraitScreen reading={props.operator} role="operator" tick={props.tick} reducedMotion={props.reducedMotion} className="mirrorFace" />
  </>;
}

const rootElement = typeof document !== 'undefined' ? document.getElementById('root') : null;
if (rootElement) createRoot(rootElement).render(<Showcase />);

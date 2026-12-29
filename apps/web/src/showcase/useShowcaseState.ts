import { useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import {
  initialToolActivity,
  pluginReadingsFromEntries,
  readToolActivity,
  TOOL_ERROR_HOLD_MS,
  TOOL_SUCCESS_SHOW_MS,
  type BackgroundWorkReceipt,
  type HerdrAttentionEntry,
  type ToolActivityKind,
  type ToolActivityState,
} from '@voidfab/vulpine-voice-client/presentation';
import type { TranscriptLine } from '../session/useVigilSession';
import type { MicChoice } from '../session/micChoice';
import { safeMonoNowMs, safeWallNowMs } from '../safeClock';
import type { VoiceSessionPhase } from '../voiceChrome';
import { clipsFolderParam, loadClipRig, roamAfterParam, type ClipRigLoad } from '../portrait/clipRigLoad';
import { fetchWithSignal } from '../portrait/fetchWithSignal';
import { settleReceipt, showcaseRig } from './switches';
import { REPLY, SHOWCASE_MIC_CHOICE, SHOWCASE_MODELS, USER } from './scripted';

const TIMELINE: [VoiceSessionPhase, number][] = [
  ['idle', 2200],
  ['listening', 1600],
  ['armed', 2600],
  ['thinking', 1800],
  ['speaking', 5600],
  ['listening', 1400],
];

const BLOCKED_PANE = (): HerdrAttentionEntry => ({
  continuityId: 'c1',
  target: 'vulpine · migration',
  paneId: 'p4',
  status: 'blocked',
  observerGeneration: 1,
  observedAtMs: safeWallNowMs(),
});

function scriptedLevel(phase: VoiceSessionPhase): number {
  if (phase === 'speaking') return 0.3 + Math.random() * 0.7;
  if (phase === 'armed') return 0.15 + Math.random() * 0.6;
  return phase === 'listening' ? Math.random() * 0.15 : 0;
}

function toolEnded(s: ToolActivityState, ok: boolean): ToolActivityState {
  const now = safeWallNowMs();
  const activity = s.activity ?? 'working';
  return ok
    ? { activity, outcome: 'success', until: now + TOOL_SUCCESS_SHOW_MS, errorUntil: 0 }
    : { activity, outcome: 'error', until: now + TOOL_ERROR_HOLD_MS, errorUntil: now + TOOL_ERROR_HOLD_MS };
}

function useScriptedTimeline(
  auto: boolean,
  seg: React.MutableRefObject<{ index: number; start: number }>,
  set: {
    phase: (p: VoiceSessionPhase) => void;
    progress: (n: number) => void;
    history: React.Dispatch<React.SetStateAction<TranscriptLine[]>>;
    herdr: (h: HerdrAttentionEntry[]) => void;
  },
) {
  useEffect(() => {
    if (!auto) return;
    let alive = true;
    let raf = 0;
    let herdrTimer: number | null = null;
    const loop = (now: number) => {
      if (!alive) return;
      let { index, start } = seg.current;
      if (now - start > TIMELINE[index]![1]) {
        const leaving = TIMELINE[index]![0];
        index = (index + 1) % TIMELINE.length;
        start = now;
        seg.current = { index, start };
        if (leaving === 'speaking') {
          set.history((h) => [...h.slice(-4), { speaker: 'You', text: USER, at: '14:31' }, { speaker: 'support', text: REPLY, at: '14:31' }]);
        }
        if (index === 3) {
          if (herdrTimer !== null) window.clearTimeout(herdrTimer);
          herdrTimer = window.setTimeout(() => {
            herdrTimer = null;
            if (alive) set.herdr([BLOCKED_PANE()]);
          }, 600);
        }
      }
      set.phase(TIMELINE[index]![0]);
      set.progress(Math.min(1, (now - start) / (TIMELINE[index]![1] * 0.85)));
      raf = window.requestAnimationFrame(loop);
    };
    raf = window.requestAnimationFrame(loop);
    return () => {
      alive = false;
      window.cancelAnimationFrame(raf);
      if (herdrTimer !== null) window.clearTimeout(herdrTimer);
    };
  }, [auto]);
}

export function useShowcaseClipRig() {
  const [loadedRig, setLoadedRig] = useState<ClipRigLoad['rig'] | null>(null);
  const [roamNow, setRoamNow] = useState(false);
  const [rigNote, setRigNote] = useState('');
  const clipRig = useMemo(() => showcaseRig(loadedRig, roamAfterParam(location.search), roamNow), [loadedRig, roamNow]);
  useEffect(() => {
    const folder = clipsFolderParam(location.search, location.origin);
    if (!folder) return;
    let live = true;
    const controller = new AbortController();
    void loadClipRig(folder, fetchWithSignal(controller.signal)).then(
      ({ rig: loaded, source, problems }) => {
        if (!live) return;
        setLoadedRig(loaded);
        setRigNote(`${source === 'theme' ? 'theme.json' : 'committed vulpi v4 table'}${problems.length ? ` · ${problems.join('; ')}` : ''}`);
      },
      () => {
        // REASON: aborted or failed clip rig load in showcase degrades cleanly without unhandled rejection
      },
    );
    return () => {
      live = false;
      controller.abort();
    };
  }, []);
  return { clipRig, rigNote, roamNow, setRoamNow };
}

export function useShowcasePlayback(stationCount: number) {
  const [auto, setAuto] = useState(true);
  const [phase, setPhase] = useState<VoiceSessionPhase>('idle');
  const [progress, setProgress] = useState(0);
  const [station, setStation] = useState(0);
  const [tuneUntil, setTuneUntil] = useState(0);
  const [herdr, setHerdr] = useState<HerdrAttentionEntry[]>([]);
  const [receipts, setReceipts] = useState<BackgroundWorkReceipt[]>([]);
  const [level, setLevel] = useState(0);
  const [tick, setTick] = useState(0);
  const [history, setHistory] = useState<TranscriptLine[]>([{ speaker: 'You', text: 'Keep going on the sweep.', at: '14:28' }]);
  const seg = useRef({ index: 0, start: safeMonoNowMs() });
  const settles = useRef(0);

  useScriptedTimeline(auto, seg, { phase: setPhase, progress: setProgress, history: setHistory, herdr: setHerdr });
  useEffect(() => {
    const t = window.setInterval(() => {
      setTick((x) => x + 1);
      setLevel(scriptedLevel(phase));
    }, 70);
    return () => window.clearInterval(t);
  }, [phase]);

  const plugins = useMemo(() => pluginReadingsFromEntries(herdr, receipts), [herdr, receipts]);
  const tuneTo = (index: number) => {
    const safeIndex = Number.isFinite(index) ? Math.max(0, Math.floor(index)) : 0;
    setStation(safeIndex);
    setTuneUntil(safeMonoNowMs() + 700);
  };
  const pin = (p: VoiceSessionPhase) => {
    setAuto(false);
    setPhase(p);
    setProgress(1);
  };
  const toggleAuto = () => {
    seg.current = { index: 0, start: safeMonoNowMs() };
    setAuto((on) => !on);
  };
  const toggleHerdr = () => setHerdr((h) => (h.length ? [] : [BLOCKED_PANE()]));
  const addReceipt = () => {
    const seq = settles.current++;
    setReceipts((r) => settleReceipt(r, seq, safeWallNowMs()));
  };
  const tune = () => {
    if (!Number.isFinite(stationCount) || stationCount <= 0) return;
    tuneTo((station + 1) % Math.floor(stationCount));
  };

  return {
    auto,
    phase,
    progress,
    station,
    tuning: tuneUntil > safeMonoNowMs(),
    herdrCount: herdr.length,
    level,
    tick,
    history,
    plugins,
    tuneTo,
    tune,
    pin,
    toggleAuto,
    toggleHerdr,
    addReceipt,
  };
}

export function useShowcaseControls(
  pin: (p: VoiceSessionPhase) => void,
  roamNow: boolean,
  setRoamNow: (next: boolean) => void,
) {
  const [micChoice, setMicChoice] = useState<MicChoice>(SHOWCASE_MIC_CHOICE);
  const [showStatus, setShowStatus] = useState(true);
  const [autoMicEnabled, setAutoMicEnabled] = useState(true);
  const [llmModel, setLlmModel] = useState(SHOWCASE_MODELS[0]!);
  const [toolState, setToolState] = useState<ToolActivityState>(initialToolActivity);
  const toolReading = readToolActivity(toolState, safeWallNowMs());

  const rigActions = {
    run: (activity: ToolActivityKind) => setToolState({ activity, outcome: 'running', until: 0, errorUntil: 0 }),
    end: (ok: boolean) => setToolState((s) => toolEnded(s, ok)),
    clear: () => setToolState(initialToolActivity),
    roam: () => {
      if (!roamNow) pin('idle');
      setRoamNow(!roamNow);
    },
  };

  return {
    controls: { micChoice, showStatus, autoMicEnabled, llmModel },
    controlHandlers: {
      chooseMic: setMicChoice,
      toggleStatus: () => setShowStatus((shown) => !shown),
      toggleAutoMic: () => setAutoMicEnabled((on) => !on),
      switchModel: setLlmModel,
    },
    toolReading,
    rigActions,
  };
}

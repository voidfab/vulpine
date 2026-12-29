import { useEffect, useState } from 'react';
import { ASCII_CELL_MIN, asciiUniforms, type AsciiUniforms } from '../effects/asciiShader';
import { formatFrameStats, FrameStatsWindow, type FrameStats } from '../effects/frameStats';
import { useCamera, type CameraState } from '../effects/useCamera';
import type { PortraitEffect, PortraitReading } from '../frame/types';

/**
 * The showcase's effects controls — the ASCII pass over the
 * support portrait and over the camera (both off until toggled), its knobs,
 * and the meters: the pass's own submit time and the page's frame interval.
 * The camera sits in the You position — the
 * operator's portrait in every frame — and the support portrait keeps its own
 * face or clip rig; the ascii toggle draws the pass over both.
 */

/** What the operator's portrait reads while the camera is live: the feed, and the pass over it when ascii is on. */
export function operatorCamera(stream: MediaStream | null, effect: PortraitEffect | null): Pick<PortraitReading, 'feed' | 'effect'> {
  if (!stream) return {};
  return effect ? { feed: { stream }, effect } : { feed: { stream } };
}

/**
 * The page's own frame interval (requestAnimationFrame to
 * requestAnimationFrame) over 60 frames, so the pass can be compared on and
 * off with one number: the pass's submit time says what it costs itself, this
 * says what the page paid.
 */
export function stepPageFrameMeter(
  meter: FrameStatsWindow,
  last: number,
  now: number,
): { last: number; stats: FrameStats | null } {
  if (!Number.isFinite(now) || now < 0 || (last > 0 && now < last)) return { last, stats: null };
  if (last) meter.record(now - last, now);
  return { last: now, stats: meter.due(now) ? meter.snapshot(now) : null };
}

function usePageFrameMeter(): FrameStats | null {
  const [stats, setStats] = useState<FrameStats | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;
    const meter = new FrameStatsWindow(60);
    let raf = 0;
    let last = 0;
    const loop = (now: number) => {
      const next = stepPageFrameMeter(meter, last, now);
      last = next.last;
      if (next.stats) setStats(next.stats);
      raf = window.requestAnimationFrame(loop);
    };
    raf = window.requestAnimationFrame(loop);
    return () => window.cancelAnimationFrame(raf);
  }, []);
  return stats;
}

/** A meter's numbers as data attributes, so `just apps::vigil-effects-bench` reads them, not the text. */
function meterData(stats: FrameStats | null): Record<string, string | undefined> {
  if (!stats || !Number.isFinite(stats.frames) || stats.frames <= 0) return {};
  const p50 = Number.isFinite(stats.p50) ? stats.p50 : 0;
  const p95 = Number.isFinite(stats.p95) ? stats.p95 : 0;
  const fps = Number.isFinite(stats.fps) && stats.fps >= 0 ? Math.round(stats.fps) : 0;
  const uploads = stats.uploads !== undefined && Number.isFinite(stats.uploads) ? String(Math.max(0, Math.round(stats.uploads))) : undefined;
  return {
    'data-p50': p50.toFixed(3), 'data-p95': p95.toFixed(3), 'data-fps': String(fps),
    'data-uploads': uploads,
  };
}

function Knob({ name, value, min, max, step, onChange }: { name: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void }) {
  return <label>{name} <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.currentTarget.value))} /></label>;
}

function cameraLine(state: CameraState, ascii: boolean, stats: FrameStats | null): string {
  if (state !== 'live') return `camera ${state}`;
  return ascii ? `camera live · ascii submit ${formatFrameStats(stats)}` : 'camera live';
}

export function useShowcaseEffects() {
  const [ascii, setAscii] = useState(false);
  const [knobs, setKnobs] = useState<AsciiUniforms>(() => asciiUniforms());
  const [portraitStats, setPortraitStats] = useState<FrameStats | null>(null);
  const [cameraStats, setCameraStats] = useState<FrameStats | null>(null);
  const pageStats = usePageFrameMeter();
  const camera = useCamera((event, data) => console.info(`[vigil] ${event}`, data));
  const cameraOn = camera.state === 'starting' || camera.state === 'live';
  const knob = (key: keyof AsciiUniforms) => (value: number) => setKnobs(asciiUniforms({ ...knobs, [key]: value }));

  const effect: PortraitEffect | null = ascii ? { kind: 'ascii', uniforms: knobs, onStats: setPortraitStats } : null;
  const operator = operatorCamera(camera.stream, ascii ? { kind: 'ascii', uniforms: knobs, onStats: setCameraStats } : null);
  const bar = <nav aria-label="Effects" className="scEffects">
    <button className={ascii ? 'on' : ''} onClick={() => { setAscii(!ascii); setPortraitStats(null); setCameraStats(null); }}>ascii</button>
    <button className={cameraOn ? 'on' : ''} onClick={cameraOn ? camera.stop : camera.start}>camera</button>
    <Knob name="cell" value={knobs.cell} min={ASCII_CELL_MIN} max={32} step={1} onChange={knob('cell')} />
    <Knob name="tint" value={knobs.tint} min={0} max={1} step={0.05} onChange={knob('tint')} />
    <Knob name="scan" value={knobs.scanlines} min={0} max={1} step={0.05} onChange={knob('scanlines')} />
  </nav>;
  // The meters keep one line of their own, each always there (the pass and the camera say "off"), so
  // switching the pass or the camera on never adds a row to the bar
  const meters = <div className="scMeters" role="group" aria-label="Meters">
    <output className="scStats" data-meter="page" {...meterData(pageStats)}>page {formatFrameStats(pageStats)}</output>
    <output className="scStats" data-meter="portrait" {...meterData(portraitStats)}>{ascii ? `ascii submit ${formatFrameStats(portraitStats)}` : 'ascii off'}</output>
    <output className="scStats" data-meter="camera">{cameraLine(camera.state, ascii, cameraStats)}</output>
  </div>;
  return { effect, operator, bar, meters };
}

import { useEffect, useRef, type CSSProperties } from 'react';
import type { IdleLife } from '@voidfab/vulpine-voice-client/presentation';
import { buildFoxDrawState, drawFox, resolveCanvasFoxState } from './canvasFox';
import { rigInputFor, type RigDraw, type RigReadingInput } from './rig';
import { safeMonoNowMs } from '../safeClock';

const CANVAS_WIDTH = 160;
const CANVAS_HEIGHT = 192;

export function CanvasFoxPortrait({ reading, life, level, reducedMotion, style, onDraw }: {
  reading: RigReadingInput;
  life: IdleLife;
  level: number;
  reducedMotion: boolean;
  style?: CSSProperties;
  onDraw?: (draw: RigDraw) => void;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const animState = resolveCanvasFoxState(rigInputFor(reading), reading.avatar);
  const latest = useRef({ animState, life, level, reducedMotion });
  latest.current = { animState, life, level, reducedMotion };

  useEffect(() => {
    onDraw?.({ state: animState, decode: reducedMotion ? 'still' : 'img', decodeMs: null });
  }, [onDraw, animState, reducedMotion]);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const paint = (nowMs: number) => {
      const cur = latest.current;
      const drawState = buildFoxDrawState(cur.animState, cur.life, cur.level, nowMs / 1000, cur.reducedMotion);
      drawFox(ctx, drawState, canvas.width, canvas.height);
    };
    paint(safeMonoNowMs());
    if (reducedMotion || typeof window.requestAnimationFrame !== 'function') return;
    let raf = 0;
    const tick = (nowMs: number) => {
      paint(nowMs);
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [reducedMotion, animState]);

  return <canvas
    ref={ref}
    className="portraitArt rigCanvas"
    width={CANVAS_WIDTH}
    height={CANVAS_HEIGHT}
    style={style}
    data-rig="canvas"
    data-rig-state={animState}
    aria-hidden="true"
  />;
}

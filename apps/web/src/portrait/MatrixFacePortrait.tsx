import { useEffect, useRef, type CSSProperties } from 'react';
import type { IdleLife } from '@voidfab/vulpine-voice-client/presentation';
import { drawMatrixFace, resolveMatrixExpression, resolveMatrixMuscles } from './matrixFace';
import { rigInputFor, type RigDraw, type RigReadingInput } from './rig';

const MATRIX_WIDTH = 160;
const MATRIX_HEIGHT = 192;

export function MatrixFace({ reading, life, mouthOpen, mouthForm, reducedMotion, style, onDraw }: {
  reading: RigReadingInput;
  life: IdleLife;
  mouthOpen: number;
  mouthForm?: number;
  reducedMotion: boolean;
  style?: CSSProperties;
  onDraw?: (draw: RigDraw) => void;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const expression = resolveMatrixExpression(rigInputFor(reading), reading.avatar);
  const muscles = resolveMatrixMuscles({
    expression,
    mouthOpen: reducedMotion ? 0 : mouthOpen,
    mouthForm,
    blink: reducedMotion ? 0 : life.blink,
  });

  useEffect(() => {
    onDraw?.({ state: expression, decode: reducedMotion ? 'still' : 'img', decodeMs: null });
  }, [onDraw, expression, reducedMotion]);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    drawMatrixFace(ctx, muscles, reducedMotion ? { x: 0, y: 0 } : life.gaze, canvas.width, canvas.height);
  }, [muscles, life.gaze.x, life.gaze.y, reducedMotion]);

  return <canvas
    ref={ref}
    className="portraitArt rigMatrix"
    width={MATRIX_WIDTH}
    height={MATRIX_HEIGHT}
    style={style}
    data-rig="matrix"
    data-rig-state={expression}
    aria-hidden="true"
  />;
}

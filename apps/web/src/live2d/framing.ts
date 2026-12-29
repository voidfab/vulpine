/**
 * How the Live2D portrait sizes its model, pure (the renderer chunk, pixiStage.ts, reads these;
 * a test reads them without loading the renderer).
 */

/** The longest texture side the portrait uploads. */
const LIVE2D_TEXTURE_MAX = 1024;
/** The share of the model's height the portrait frames (its head and shoulders). */
const LIVE2D_BUST = 0.55;

/** The size a texture is uploaded at: its own when within `max`, else scaled to fit, aspect kept. Pure. */
export function textureSize(width: number, height: number, max: number = LIVE2D_TEXTURE_MAX): { width: number; height: number } {
  const safeMax = Number.isFinite(max) && max >= 1 ? Math.floor(max) : LIVE2D_TEXTURE_MAX;
  const w = Number.isFinite(width) && width > 0 ? width : 1;
  const h = Number.isFinite(height) && height > 0 ? height : 1;
  const scale = Math.min(1, safeMax / Math.max(w, h, 1));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/** Where the model sits in the box: its head and shoulders filling the height, centered. Pure. */
export function bustFraming(modelWidth: number, modelHeight: number, boxWidth: number, boxHeight: number, bust: number = LIVE2D_BUST):
  { scale: number; x: number; y: number } {
  const mw = Number.isFinite(modelWidth) && modelWidth > 0 ? modelWidth : 1;
  const mh = Number.isFinite(modelHeight) && modelHeight > 0 ? modelHeight : 1;
  const bw = Number.isFinite(boxWidth) && boxWidth >= 0 ? boxWidth : 0;
  const bh = Number.isFinite(boxHeight) && boxHeight >= 0 ? boxHeight : 0;
  const b = Number.isFinite(bust) && bust > 0 ? bust : LIVE2D_BUST;
  const rawScale = Math.min(bh / Math.max(1, mh * b), (bw / Math.max(1, mw)) * 1.6);
  const scale = Number.isFinite(rawScale) && rawScale >= 0 ? rawScale : 0;
  const drawnW = mw * scale;
  const rawX = Number.isFinite(drawnW) ? (bw - drawnW) / 2 : 0;
  const x = Number.isFinite(rawX) ? rawX : 0;
  const rawY = bh * 0.02;
  const y = Number.isFinite(rawY) ? rawY : 0;
  return { scale, x, y };
}

/** One mask render texture holds 36 clipping masks; more take 32 per texture (the Cubism Framework's own limits). Pure. */
export function maskRenderTextures(masks: number): number {
  if (!Number.isFinite(masks) || masks <= 36) return 1;
  return Math.ceil(masks / 32);
}

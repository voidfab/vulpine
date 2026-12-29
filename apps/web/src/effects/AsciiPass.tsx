import { useEffect, useRef, type CSSProperties } from 'react';
import { cleanDisplayText } from '../displaySanitize';
import {
  ASCII_FRAGMENT_SOURCE,
  ASCII_UNIFORM_NAMES,
  ASCII_VERTEX_SOURCE,
  asciiUniforms,
  fitRect,
  sampleLod,
  type AsciiUniformName,
  type AsciiUniforms,
  type FitMode,
} from './asciiShader';
import { FrameStatsWindow, type FrameStats } from './frameStats';
import { safeMonoNowMs } from '../safeClock';

export type AsciiPassState = 'off' | 'running' | 'unsupported' | 'error';

export type KeyedSource = { image: TexImageSource; key: unknown };

export type PassSource = TexImageSource | KeyedSource | null;

type LivePassInputs = {
  source: () => PassSource;
  uniforms: Partial<AsciiUniforms> | undefined;
  level: number | undefined;
  fit: FitMode;
  mirror: boolean;
  onStats: ((stats: FrameStats) => void) | undefined;
  onState: ((state: AsciiPassState, detail?: string) => void) | undefined;
};

type CanvasMetrics = { dpr: number; width: number; height: number };

const MAX_CANVAS_EXTENT = 16384;

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function validSize(w: unknown, h: unknown): { w: number; h: number } | null {
  return isPositiveFinite(w) && isPositiveFinite(h) ? { w, h } : null;
}

function readTagName(source: object): string {
  // SAFETY: DOM elements in TexImageSource expose tagName while bitmaps/VideoFrames omit it
  const raw = (source as { tagName?: unknown }).tagName;
  return typeof raw === 'string' ? raw.toUpperCase() : '';
}

function isVideoFrameLike(source: object): source is VideoFrame {
  // SAFETY: VideoFrame exposes numeric displayWidth; other TexImageSource variants omit it
  return typeof (source as { displayWidth?: unknown }).displayWidth === 'number';
}

function isImageBitmapLike(source: object): boolean {
  return typeof ImageBitmap === 'function' && source instanceof ImageBitmap;
}

function isKeyed(source: PassSource): source is KeyedSource {
  return typeof source === 'object' && source !== null && Object.hasOwn(source, 'image') && Object.hasOwn(source, 'key');
}

export function uploadKey(source: TexImageSource): unknown {
  const tag = readTagName(source);
  if (tag === 'IMG') {
    // SAFETY: tagName === 'IMG' identifies an HTMLImageElement texture source
    const img = source as HTMLImageElement;
    return img.currentSrc || img.src;
  }
  if (tag === 'VIDEO') {
    // SAFETY: tagName === 'VIDEO' identifies an HTMLVideoElement texture source
    const video = source as HTMLVideoElement;
    return Number.isFinite(video.currentTime) ? video.currentTime : Symbol('video');
  }
  if (isVideoFrameLike(source) || isImageBitmapLike(source)) return source;
  return Symbol('canvas');
}

export function passInput(source: PassSource): { image: TexImageSource; key: unknown } | null {
  if (!source || typeof source !== 'object') return null;
  if (isKeyed(source)) return source.image && typeof source.image === 'object' ? source : null;
  return { image: source, key: uploadKey(source) };
}

export function needsUpload(last: { image: TexImageSource; key: unknown } | null, next: { image: TexImageSource; key: unknown }): boolean {
  return !last || last.image !== next.image || !Object.is(last.key, next.key);
}

export type AsciiPassProps = {
  source: () => PassSource;
  uniforms?: Partial<AsciiUniforms>;
  level?: number;
  reducedMotion: boolean;
  fit?: FitMode;
  mirror?: boolean;
  onStats?: (stats: FrameStats) => void;
  onState?: (state: AsciiPassState, detail?: string) => void;
  className?: string;
  style?: CSSProperties;
};

function mediaElementSize(tag: string, source: TexImageSource): { w: number; h: number } | null {
  if (tag === 'IMG') {
    // SAFETY: tagName === 'IMG' identifies an HTMLImageElement texture source
    const img = source as HTMLImageElement;
    return img.complete ? validSize(img.naturalWidth, img.naturalHeight) : null;
  }
  // SAFETY: tagName === 'VIDEO' identifies an HTMLVideoElement texture source
  const video = source as HTMLVideoElement;
  return video.readyState >= 2 ? validSize(video.videoWidth, video.videoHeight) : null;
}

export function sourceSize(source: TexImageSource | null): { w: number; h: number } | null {
  if (!source || typeof source !== 'object') return null;
  const tag = readTagName(source);
  if (tag === 'IMG' || tag === 'VIDEO') return mediaElementSize(tag, source);
  if (isVideoFrameLike(source)) return validSize(source.displayWidth, source.displayHeight);
  // SAFETY: remaining TexImageSource variants (canvas, ImageBitmap, ImageData) expose numeric width/height
  const sized = source as { width?: unknown; height?: unknown };
  return validSize(sized.width, sized.height);
}

export function resolveCanvasMetrics(clientWidth: number, clientHeight: number, rawDpr: number): CanvasMetrics {
  const dpr = isPositiveFinite(rawDpr) ? Math.min(2, rawDpr) : 1;
  const width = isPositiveFinite(clientWidth) ? Math.min(MAX_CANVAS_EXTENT, Math.max(1, Math.round(clientWidth * dpr))) : 1;
  const height = isPositiveFinite(clientHeight) ? Math.min(MAX_CANVAS_EXTENT, Math.max(1, Math.round(clientHeight * dpr))) : 1;
  return { dpr, width, height };
}

type GlPass = {
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  shaders: WebGLShader[];
  vao: WebGLVertexArrayObject;
  texture: WebGLTexture;
  loc: Record<AsciiUniformName, WebGLUniformLocation | null>;
};

function safeErrorString(error: unknown, preferName: boolean): string {
  try {
    if (error instanceof Error) return preferName ? error.name : error.message;
    return preferName ? '' : String(error);
  } catch {
    // REASON: hostile error values with throwing getters/toString fall back to static detail
    return '';
  }
}

function errorDetail(error: unknown, fallback: string, preferName = false): string {
  return cleanDisplayText(safeErrorString(error, preferName)) || fallback;
}

function compile(gl: WebGL2RenderingContext, type: number, text: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('createShader failed');
  gl.shaderSource(shader, text);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'compile failed';
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function compileProgramShaders(gl: WebGL2RenderingContext): WebGLShader[] {
  const vertex = compile(gl, gl.VERTEX_SHADER, ASCII_VERTEX_SOURCE);
  try {
    return [vertex, compile(gl, gl.FRAGMENT_SHADER, ASCII_FRAGMENT_SOURCE)];
  } catch (error) {
    gl.deleteShader(vertex);
    throw error;
  }
}

function deletePartialPass(
  gl: WebGL2RenderingContext,
  shaders: readonly WebGLShader[],
  program: WebGLProgram | null,
  vao: WebGLVertexArrayObject | null,
  texture: WebGLTexture | null,
): void {
  if (texture) gl.deleteTexture(texture);
  if (vao) gl.deleteVertexArray(vao);
  for (const shader of shaders) gl.deleteShader(shader);
  if (program) gl.deleteProgram(program);
}

function configurePassTexture(gl: WebGL2RenderingContext, texture: WebGLTexture): void {
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

function queryUniformLocations(gl: WebGL2RenderingContext, program: WebGLProgram): GlPass['loc'] {
  // SAFETY: null-prototype map populated for every key in ASCII_UNIFORM_NAMES
  const loc = Object.create(null) as GlPass['loc'];
  for (const name of ASCII_UNIFORM_NAMES) loc[name] = gl.getUniformLocation(program, name);
  return loc;
}

function createPass(gl: WebGL2RenderingContext): GlPass {
  const shaders = compileProgramShaders(gl);
  const program = gl.createProgram();
  const vao = gl.createVertexArray();
  const texture = gl.createTexture();
  if (!program || !vao || !texture) {
    deletePartialPass(gl, shaders, program, vao, texture);
    throw new Error('GL object creation failed');
  }
  for (const shader of shaders) gl.attachShader(program, shader);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? 'link failed';
    // SAFETY: disposePass only releases gl, program, shaders, vao, and texture; loc is unused
    disposePass({ gl, program, shaders, vao, texture, loc: {} as GlPass['loc'] });
    throw new Error(log);
  }
  configurePassTexture(gl, texture);
  return { gl, program, shaders, vao, texture, loc: queryUniformLocations(gl, program) };
}

function disposePass(pass: GlPass): void {
  const { gl } = pass;
  gl.deleteTexture(pass.texture);
  gl.deleteVertexArray(pass.vao);
  for (const shader of pass.shaders) {
    gl.detachShader(pass.program, shader);
    gl.deleteShader(shader);
  }
  gl.deleteProgram(pass.program);
}

function safeNotifyState(onState: AsciiPassProps['onState'], state: AsciiPassState, detail?: string): void {
  try {
    onState?.(state, detail);
  } catch {
    // REASON: isolate state observer failures from WebGL lifecycle
  }
}

function safeLoseContext(gl: WebGL2RenderingContext): void {
  try {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    // REASON: context release is best-effort during teardown when the canvas is already detached
  }
}

function safeDisposePass(pass: GlPass | null): void {
  if (!pass) return;
  try {
    if (!pass.gl.isContextLost()) disposePass(pass);
  } catch {
    // REASON: browser reclaims WebGL objects automatically when context teardown races with unmount
  }
}

function syncCanvasSize(canvas: HTMLCanvasElement, rawDpr: number): CanvasMetrics {
  const metrics = resolveCanvasMetrics(canvas.clientWidth, canvas.clientHeight, rawDpr);
  if (canvas.width !== metrics.width || canvas.height !== metrics.height) {
    canvas.width = metrics.width;
    canvas.height = metrics.height;
  }
  return metrics;
}

function safeReadPassInput(readSource: () => PassSource): { image: TexImageSource; key: unknown } | null {
  try {
    return passInput(readSource());
  } catch {
    // REASON: transient source getter errors skip one frame instead of crashing RAF loop
    return null;
  }
}

function uploadIfChanged(
  pass: GlPass,
  next: { image: TexImageSource; key: unknown },
  uploaded: { image: TexImageSource; key: unknown } | null,
): { ok: true; uploaded: { image: TexImageSource; key: unknown }; didUpload: boolean } | { ok: false; detail: string } {
  if (!needsUpload(uploaded, next)) return { ok: true, uploaded: uploaded!, didUpload: false };
  const { gl } = pass;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, pass.texture);
  try {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, next.image);
    gl.generateMipmap(gl.TEXTURE_2D);
    return { ok: true, uploaded: next, didUpload: true };
  } catch (error) {
    return { ok: false, detail: errorDetail(error, 'upload failed', true) };
  }
}

function submitDraw(
  pass: GlPass,
  input: LivePassInputs,
  size: { w: number; h: number },
  metrics: CanvasMetrics,
): void {
  const { gl, loc } = pass;
  const u = asciiUniforms({ ...input.uniforms, ...(input.level === undefined ? {} : { level: input.level }) });
  const cell = u.cell * metrics.dpr;
  const fit: FitMode = input.fit === 'cover' ? 'cover' : 'contain';
  const rect = fitRect(fit, size.w, size.h, metrics.width, metrics.height);
  gl.viewport(0, 0, metrics.width, metrics.height);
  gl.useProgram(pass.program);
  gl.bindVertexArray(pass.vao);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, pass.texture);
  gl.uniform1i(loc.u_source, 0);
  gl.uniform2f(loc.u_resolution, metrics.width, metrics.height);
  gl.uniform4f(loc.u_fit, rect.x, rect.y, rect.w, rect.h);
  gl.uniform1f(loc.u_lod, sampleLod(cell, size.w, rect.w));
  gl.uniform1f(loc.u_cell, cell);
  gl.uniform1f(loc.u_tint, u.tint);
  gl.uniform1f(loc.u_curve, u.curve);
  gl.uniform1f(loc.u_level, u.level);
  gl.uniform1f(loc.u_scanlines, u.scanlines);
  gl.uniform1f(loc.u_mirror, input.mirror ? 1 : 0);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

function recordAndEmitStats(
  stats: FrameStatsWindow,
  onStats: ((stats: FrameStats) => void) | undefined,
  elapsedMs: number,
  at: number,
  uploads: number,
): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || !Number.isFinite(at)) return uploads;
  stats.record(elapsedMs, at);
  if (!onStats || !stats.due(at)) return uploads;
  try {
    onStats({ ...stats.snapshot(at), uploads });
  } catch {
    // REASON: isolate stats callback errors so render loop and upload reset continue
  }
  return 0;
}

type RenderState = {
  uploaded: { image: TexImageSource; key: unknown } | null;
  uploads: number;
};

type FrameOutcome = { status: 'skip' } | { status: 'rendered' } | { status: 'error'; detail: string };

function renderReadyFrame(
  pass: GlPass,
  input: LivePassInputs,
  metrics: CanvasMetrics,
  stats: FrameStatsWindow,
  state: RenderState,
): FrameOutcome {
  const next = safeReadPassInput(input.source);
  const size = next ? sourceSize(next.image) : null;
  if (!next || !size) return { status: 'skip' };
  const start = safeMonoNowMs();
  const upload = uploadIfChanged(pass, next, state.uploaded);
  if (!upload.ok) return { status: 'error', detail: upload.detail };
  state.uploaded = upload.uploaded;
  if (upload.didUpload) state.uploads += 1;
  submitDraw(pass, input, size, metrics);
  const end = safeMonoNowMs();
  state.uploads = recordAndEmitStats(stats, input.onStats, end - start, end, state.uploads);
  return { status: 'rendered' };
}

function mountAsciiPass(canvas: HTMLCanvasElement, live: { current: LivePassInputs }): (() => void) | undefined {
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: false });
  if (!gl) {
    safeNotifyState(live.current.onState, 'unsupported', 'no WebGL2');
    return undefined;
  }
  let pass: GlPass | null = null;
  try {
    pass = createPass(gl);
  } catch (error) {
    safeNotifyState(live.current.onState, 'error', errorDetail(error, 'init failed'));
    safeLoseContext(gl);
    return undefined;
  }
  const stats = new FrameStatsWindow(60);
  const renderState: RenderState = { uploaded: null, uploads: 0 };
  let raf = 0;
  let stopped = false;
  let reported: AsciiPassState | null = null;
  const report = (state: AsciiPassState, detail?: string) => {
    if (reported === state) return;
    reported = state;
    safeNotifyState(live.current.onState, state, detail);
  };
  const stopWithError = (detail: string) => {
    stopped = true;
    window.cancelAnimationFrame(raf);
    report('error', detail);
  };
  const onLost = (event: Event) => {
    event.preventDefault();
    stopWithError('context lost');
  };
  canvas.addEventListener('webglcontextlost', onLost);

  const stepFrame = () => {
    if (stopped || !pass) return;
    if (gl.isContextLost()) {
      stopWithError('context lost');
      return;
    }
    raf = window.requestAnimationFrame(stepFrame);
    const metrics = syncCanvasSize(canvas, window.devicePixelRatio);
    const outcome = renderReadyFrame(pass, live.current, metrics, stats, renderState);
    if (outcome.status === 'error') stopWithError(outcome.detail);
    else if (outcome.status === 'rendered') report('running');
  };
  raf = window.requestAnimationFrame(stepFrame);

  return () => {
    stopped = true;
    window.cancelAnimationFrame(raf);
    canvas.removeEventListener('webglcontextlost', onLost);
    safeDisposePass(pass);
    pass = null;
    if (!canvas.isConnected) safeLoseContext(gl);
    safeNotifyState(live.current.onState, 'off');
  };
}

export function AsciiPass({ source, uniforms, level, reducedMotion, fit = 'contain', mirror = false, onStats, onState, className = '', style }: AsciiPassProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const live = useRef<LivePassInputs>({ source, uniforms, level, fit, mirror, onStats, onState });
  live.current = { source, uniforms, level, fit, mirror, onStats, onState };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (reducedMotion || !canvas) {
      safeNotifyState(live.current.onState, 'off');
      return;
    }
    return mountAsciiPass(canvas, live);
  }, [reducedMotion]);

  if (reducedMotion) return null;
  return <canvas ref={canvasRef} className={`asciiPass ${className}`.trim()} style={style} aria-hidden="true" />;
}

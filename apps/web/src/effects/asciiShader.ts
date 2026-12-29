/**
 * The ASCII effects pass's shader and its math.
 *
 * One WebGL2 fragment shader turns any texture (the portrait's art, a clip
 * rig's frame, a camera's `<video>`) into cells of 5x5 bitmap glyphs:
 *
 * - each cell samples the source once, at its center, at the mip level whose
 *   texels span one cell, so the mipmaps do the averaging (after video2ascii's
 *   `generateMipmap` per frame; MIT);
 * - Rec.709 luma, gained by the played level and raised to a curve, picks one
 *   of nine glyphs in steps of 0.1; each glyph is a 25-bit mask (the glyph
 *   table and the bit order are opentouchdesigner's ascii.json:13-17, MIT);
 * - the color blends a phosphor green toward the source's own color, and a
 *   CRT scanline darkens every other device row.
 *
 * Clean-room: the shader below is written for this pass, not copied. The
 * uniforms are a plain JSON object ({@link AsciiUniforms}) so a decision model
 * or a theme may set them later; {@link asciiUniforms} clamps whatever it is
 * given and never lets a NaN reach the GPU. The functions below mirror the
 * shader's math for the tests (the test runner has no WebGL).
 */

/** The nine glyphs, darkest first: `.` `:` `-` … up to the densest. Bit `(4 - col) + 5 * (4 - row)`, row 0 the top. */
export const ASCII_GLYPHS: readonly number[] = [4, 131200, 14336, 145536, 1016800, 18157905, 27070835, 11512810, 15455950];

/** The pass's knobs. Cell in CSS-independent canvas px; the rest 0..1 except the curve (an exponent). */
export type AsciiUniforms = {
  /** Cell size in CSS px (ASCII_CELL_MIN..64; the pass multiplies it by the device pixel ratio): bigger is chunkier letters. */
  cell: number;
  /** 0 is phosphor green, 1 is the source's own color. */
  tint: number;
  /** The brightness curve, an exponent (0.25..4): above 1 is sparser. */
  curve: number;
  /** The played level (0..1); brightens the glyphs. The portrait feeds the Client Core's played-path level. */
  level: number;
  /** CRT scanline strength (0..1). */
  scanlines: number;
};

/**
 * The smallest cell, in CSS px. It was 4. A glyph is 5 x 5 bits, so it reads as a letter while a cell spans 5 device px or
 * more; under that the glyph's bits were skipped (at 4 px on a 1x screen the portrait painted nothing at all). Under
 * ASCII_GLYPH_PX a cell now draws a halftone dot sized by its glyph, so 2 still draws the portrait legibly as a fine
 * grain at 1x and at 2x (4 device px); 1 would only redraw the source under scanlines. */
export const ASCII_CELL_MIN = 2;

/** The device px a 5 x 5 glyph needs; a smaller cell draws a halftone dot (asciiCellDot). */
const ASCII_GLYPH_PX = 5;

/**
 * What a cell of `cellPx` device px draws for `glyph` (0..8) under a glyph's size: a centered square dot of
 * this side in device px (at least 1), so the tone still reads as a fine halftone; null when the cell draws the glyph.
 * Mirrors the shader.
 */
export function asciiCellDot(cellPx: number, glyph: number): number | null {
  if (!Number.isFinite(cellPx) || !(cellPx < ASCII_GLYPH_PX)) return null;
  const g = Number.isFinite(glyph) ? Math.min(8, Math.max(0, glyph)) : 0;
  return Math.max(1, (Math.max(0, cellPx) * (g + 1)) / 9);
}

export const DEFAULT_ASCII_UNIFORMS: Readonly<AsciiUniforms> = Object.freeze({ cell: 10, tint: 0, curve: 0.9, level: 0, scanlines: 0.35 });

const RANGES: Record<keyof AsciiUniforms, [number, number]> = {
  cell: [ASCII_CELL_MIN, 64],
  tint: [0, 1],
  curve: [0.25, 4],
  level: [0, 1],
  scanlines: [0, 1],
};

/** A whole, clamped uniform set from a partial one; a value that is not a finite number takes the default. */
export function asciiUniforms(partial: Partial<AsciiUniforms> = {}): AsciiUniforms {
  const out = { ...DEFAULT_ASCII_UNIFORMS };
  // SAFETY: Object.keys iterates own enumerable keys of RANGES matching keyof AsciiUniforms
  const keys = Object.keys(RANGES) as (keyof AsciiUniforms)[];
  for (const key of keys) {
    const value = partial[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    const [lo, hi] = RANGES[key];
    out[key] = Math.min(hi, Math.max(lo, value));
  }
  return out;
}

/** The cells a canvas splits into (partial cells at the edges count). */
export function asciiGrid(width: number, height: number, cell: number): { cell: number; cols: number; rows: number } {
  const size = Number.isFinite(cell) ? Math.max(ASCII_CELL_MIN, cell) : DEFAULT_ASCII_UNIFORMS.cell;
  const w = Number.isFinite(width) && width > 0 ? width : 0;
  const h = Number.isFinite(height) && height > 0 ? height : 0;
  return { cell: size, cols: Math.ceil(w / size), rows: Math.ceil(h / size) };
}

/** Under this (after gain and curve) a cell draws nothing, so a dark ground stays dark. */
const ASCII_BLANK_BELOW = 0.03;

/** The played level's gain on luma: 1 at silence, 1.4 at full level. */
function levelGain(level: number): number {
  return 1 + 0.4 * Math.min(1, Math.max(0, Number.isFinite(level) ? level : 0));
}

/** The glyph a cell draws for its luma (0..8), or -1 for blank. Mirrors the shader. */
export function glyphIndex(luma: number, curve: number, level = 0): number {
  if (!Number.isFinite(luma)) return -1;
  const c = Number.isFinite(curve) && curve > 0 ? curve : DEFAULT_ASCII_UNIFORMS.curve;
  const l = Math.pow(Math.min(1, Math.max(0, luma * levelGain(level))), c);
  if (!Number.isFinite(l) || l < ASCII_BLANK_BELOW) return -1;
  return Math.min(8, Math.max(0, Math.ceil(l * 10) - 1));
}

/** Whether a glyph lights the pixel at column `col`, row `row` (0..4, row 0 the top). Mirrors the shader. */
export function glyphBitAt(bits: number, col: number, row: number): boolean {
  if (!Number.isInteger(col) || !Number.isInteger(row) || col < 0 || row < 0 || col > 4 || row > 4) return false;
  return ((bits >> ((4 - col) + 5 * (4 - row))) & 1) === 1;
}

export type FitMode = 'contain' | 'cover';
export type FitRect = { x: number; y: number; w: number; h: number };

/** Where a source of `sw`x`sh` lands in a `dw`x`dh` canvas (CSS object-fit). */
export function fitRect(mode: FitMode, sw: number, sh: number, dw: number, dh: number): FitRect {
  const bw = Number.isFinite(dw) && dw > 0 ? dw : 0;
  const bh = Number.isFinite(dh) && dh > 0 ? dh : 0;
  if (!(Number.isFinite(sw) && Number.isFinite(sh) && sw > 0 && sh > 0)) return { x: 0, y: 0, w: bw, h: bh };
  const scale = mode === 'cover' ? Math.max(bw / sw, bh / sh) : Math.min(bw / sw, bh / sh);
  if (!Number.isFinite(scale)) return { x: 0, y: 0, w: bw, h: bh };
  const w = sw * scale;
  const h = sh * scale;
  if (!Number.isFinite(w) || !Number.isFinite(h)) return { x: 0, y: 0, w: bw, h: bh };
  return { x: (bw - w) / 2, y: (bh - h) / 2, w, h };
}

/** The source mip level whose texels span one cell: log2(cell * source px per drawn px), never under 0. */
export function sampleLod(cell: number, sourceExtent: number, drawnExtent: number): number {
  if (!(Number.isFinite(cell) && cell > 0 && Number.isFinite(sourceExtent) && sourceExtent > 0 && Number.isFinite(drawnExtent) && drawnExtent > 0)) return 0;
  const lod = Math.log2((cell * sourceExtent) / drawnExtent);
  return Number.isFinite(lod) ? Math.max(0, lod) : 0;
}

/** Every uniform the pass sets each frame (the source-text test checks each is declared). */
export const ASCII_UNIFORM_NAMES = ['u_source', 'u_resolution', 'u_fit', 'u_lod', 'u_cell', 'u_tint', 'u_curve', 'u_level', 'u_scanlines', 'u_mirror'] as const;
export type AsciiUniformName = (typeof ASCII_UNIFORM_NAMES)[number];

/** A full-screen triangle from the vertex id alone: no buffers. */
export const ASCII_VERTEX_SOURCE = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

export const ASCII_FRAGMENT_SOURCE = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D u_source;
uniform vec2 u_resolution;
uniform vec4 u_fit;
uniform float u_lod;
uniform float u_cell;
uniform float u_tint;
uniform float u_curve;
uniform float u_level;
uniform float u_scanlines;
uniform float u_mirror;

const int GLYPHS[9] = int[9](${ASCII_GLYPHS.join(', ')});
const vec3 PHOSPHOR = vec3(0.25, 1.0, 0.45);

out vec4 outColor;

// one glyph pixel; local is the cell in [0,1)^2, y down; bit (4 - col) + 5 * (4 - row)
float glyphBit(int bits, vec2 local) {
  vec2 g = (local - 0.5) * 1.1 + 0.5;
  int col = int(floor(g.x * 5.0));
  int row = int(floor(g.y * 5.0));
  if (col < 0 || row < 0 || col > 4 || row > 4) return 0.0;
  return float((bits >> ((4 - col) + 5 * (4 - row))) & 1);
}

void main() {
  // canvas px, y down (row 0 of the uploaded source is its top)
  vec2 frag = vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y);
  float cell = max(u_cell, ${ASCII_CELL_MIN.toFixed(1)});
  vec2 index = floor(frag / cell);
  vec2 centre = (index + 0.5) * cell;
  vec2 uv = (centre - u_fit.xy) / u_fit.zw;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThanEqual(uv, vec2(1.0)))) {
    outColor = vec4(0.0);
    return;
  }
  if (u_mirror > 0.5) uv.x = 1.0 - uv.x;
  vec4 src = textureLod(u_source, uv, u_lod);
  float gain = 1.0 + 0.4 * clamp(u_level, 0.0, 1.0);
  float luma = dot(src.rgb, vec3(0.2126, 0.7152, 0.0722)) * src.a;
  float l = pow(clamp(luma * gain, 0.0, 1.0), u_curve);
  if (l < ${ASCII_BLANK_BELOW.toFixed(2)}) {
    outColor = vec4(0.0);
    return;
  }
  int glyph = int(clamp(ceil(l * 10.0) - 1.0, 0.0, 8.0));
  // a cell under a glyph's 5 device px cannot draw its bits (it skips rows and columns, and a
  // glyph whose bits it skips draws nothing); it draws a halftone dot instead, its side growing with the glyph
  float side = max(1.0, cell * float(glyph + 1) / 9.0);
  vec2 off = abs(frag - centre);
  float on = cell < ${ASCII_GLYPH_PX.toFixed(1)} ? step(max(off.x, off.y), side * 0.5) : glyphBit(GLYPHS[glyph], (frag - index * cell) / cell);
  float scan = 1.0 - u_scanlines * 0.55 * (1.0 - step(0.5, fract(gl_FragCoord.y * 0.5)));
  vec3 color = mix(PHOSPHOR, src.rgb * 1.4, clamp(u_tint, 0.0, 1.0)) * min(gain, 1.25);
  float alpha = on * scan;
  outColor = vec4(color * alpha, alpha);
}
`;

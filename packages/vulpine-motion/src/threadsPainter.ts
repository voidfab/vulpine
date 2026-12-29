// The GPU half of Threads. Every line is a ribbon of triangles bent in the vertex shader, so a line costs only the
// pixels it covers, and its soft edge comes from its own distance field instead of from multisampling.
import { attempt, type Undo } from "./stage";
import type { Rgba } from "./values";

export type Look = {
  near: Rgba;
  far: Rgba;
  count: number;
  weight: number;
  softness: number;
  wave: number;
  spread: number;
  frequency: number;
  loosenAt: number;
  loosenSpread: number;
  /** Radians. */
  slant: number;
  seed: number;
  thinning: number;
  brightness: number;
  edgeFade: number;
};

export type Moment = {
  /** Four wave phases, each kept within one turn so a long run loses no precision. */
  phases: readonly number[];
  sway: readonly [number, number];
  /** Pointer in CSS pixels from the box's top left, and how far the lines part. */
  part: readonly [number, number, number];
};

export type Painter = { paint(look: Look, moment: Moment, width: number, height: number, density: number): void; free: Undo };

const STEPS = 220;
const MOST_PIXELS = 8.3e6;

const VERTEX = `
precision highp float;
attribute vec3 a_at;           // along the line 0..1, side of the ribbon -1..1, place in the sheaf 0..1
uniform vec2 u_size;           // drawing pixels
uniform float u_px;            // drawing pixels per CSS pixel
uniform vec4 u_phase;
uniform vec4 u_shape;          // wave, spread, frequency, slant
uniform vec4 u_line;           // weight, softness, thinning, seed
uniform vec2 u_loose;          // where, how staggered
uniform vec2 u_sway;
uniform vec3 u_part;
varying float v_off;
varying float v_half;
varying float v_blur;
varying float v_ink;
varying float v_far;

const float TAU = 6.2831853;

// A slow, smooth wander from line to line, different for each seed.
float wander(float l, float k) {
  return sin(l * 5.1 * k + u_line.w * 1.7 + k) * 0.6 + sin(l * 12.7 * k - u_line.w * 2.3 + k * 4.0) * 0.4;
}

float looseness(float s, float l) {
  float from = u_loose.x + wander(l, 1.0) * 0.5 * u_loose.y;
  float t = clamp((s - from) / 0.6, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

float waves(float s, float l) {
  float f = s * u_shape.z * TAU;
  float own = wander(l, 0.7);
  // A little of each line's own will, so that neighbors cross instead of lying like cloth.
  float will = sin(l * 389.0 + u_line.w) * 0.16 + sin(l * 151.0 - u_line.w) * 0.12;
  float a = sin(f * 0.62 + u_phase.x + l * 1.9 + will + u_sway.x * 0.9);
  float b = sin(f * 1.13 - u_phase.y - l * 3.4 - will * 1.6 + 1.1 * sin(f * 0.37 + u_phase.w + l * 2.2) + u_sway.x * 0.5);
  float c = sin(f * 1.97 + u_phase.z + l * 6.3 + own * 1.4);
  return a * 0.46 + b * 0.34 + c * 0.14 + own * 0.1;
}

// The line's own frame: x runs along the sheaf, y across it, from the middle of the box.
vec2 bend(float s, float l, vec2 extent) {
  float k = looseness(s, l);
  float reach = u_shape.x * (1.0 + 0.45 * u_sway.y) * (0.55 + 0.45 * k);
  float y = (l - 0.5) * u_shape.y + k * waves(s, l) * reach * 0.42;
  return vec2((s - 0.5) * extent.x, y * extent.y);
}

void main() {
  float s = a_at.x;
  float l = a_at.z;
  float c = cos(u_shape.w);
  float n = sin(u_shape.w);
  vec2 extent = vec2(abs(u_size.x * c) + abs(u_size.y * n), abs(u_size.x * n) + abs(u_size.y * c));
  extent.x += 16.0 * u_px;

  vec2 here = bend(s, l, extent);
  vec2 next = bend(s + 0.002, l, extent);

  if (u_part.z > 0.0) {
    vec2 q = u_part.xy - 0.5 * u_size;
    vec2 finger = vec2(q.x * c + q.y * n, q.y * c - q.x * n);
    float r = 0.5 * min(150.0 * u_px, max(u_size.x, u_size.y) * 0.4);
    // Which side of the finger a line passes is settled once for the whole line, so it never tears.
    float gap = bend(finger.x / extent.x + 0.5, l, extent).y - finger.y;
    float push = r * u_part.z * gap / sqrt(gap * gap + 9.0 * u_px * u_px) * exp(-abs(gap) / (r * 1.6));
    vec2 d = (vec2(here.x, next.x) - finger.x) / (r * 1.5);
    here.y += push * exp(-d.x * d.x);
    next.y += push * exp(-d.y * d.y);
  }

  vec2 along = normalize(next - here);
  vec2 normal = vec2(-along.y, along.x);
  float k = looseness(s, l);
  float wide = u_line.x * mix(1.0, 0.4, l) * u_px;
  float shown = max(wide, 1.0);
  v_half = 0.5 * shown;
  v_blur = 0.6 + u_line.y * u_px * (0.15 + 2.6 * l * l * k);
  float edge = v_half + v_blur + 0.5;
  v_off = a_at.y * edge;
  // A line thinner than a pixel, or spread by blur, keeps its total ink.
  v_ink = min(wide, 1.0) * shown / (shown + v_blur - 0.6) * (1.0 - u_line.z * l);
  v_far = l;

  vec2 at = here + normal * v_off;
  vec2 page = vec2(at.x * c - at.y * n, at.x * n + at.y * c);
  gl_Position = vec4(page.x * 2.0 / u_size.x, -page.y * 2.0 / u_size.y, 0.0, 1.0);
}`;

const FRAGMENT = `
precision highp float;
uniform vec2 u_size;
uniform vec4 u_near;
uniform vec4 u_far;
uniform vec2 u_tone;           // brightness, edge dissolve
varying float v_off;
varying float v_half;
varying float v_blur;
varying float v_ink;
varying float v_far;

void main() {
  float cover = 1.0 - smoothstep(v_half - v_blur, v_half + v_blur, abs(v_off));
  vec4 color = mix(u_near, u_far, v_far);
  vec2 at = gl_FragCoord.xy / u_size;
  vec2 margin = min(at, 1.0 - at);
  vec2 inside = smoothstep(vec2(0.0), vec2(max(u_tone.y * 0.5, 0.0001)), margin);
  float edge = mix(1.0, inside.x * inside.y, step(0.0005, u_tone.y));
  float alpha = clamp(cover * v_ink * color.a * u_tone.x * 0.85, 0.0, 1.0) * edge;
  gl_FragColor = vec4(color.rgb * alpha, alpha);
}`;

/** One long strip: every line's ribbon, joined to the next by triangles of no size. */
function ribbons(count: number): Float32Array {
  const perLine = (STEPS + 1) * 2 + 2;
  const data = new Float32Array(count * perLine * 3);
  let i = 0;
  const put = (s: number, side: number, l: number) => {
    data[i++] = s;
    data[i++] = side;
    data[i++] = l;
  };
  for (let n = 0; n < count; n += 1) {
    // The faint far side is laid down first, the bold near side over it.
    const l = count > 1 ? 1 - n / (count - 1) : 0;
    put(0, -1, l);
    for (let step = 0; step <= STEPS; step += 1) {
      put(step / STEPS, -1, l);
      put(step / STEPS, 1, l);
    }
    put(1, 1, l);
  }
  return data;
}

/** A painter for the canvas, or null where WebGL cannot be had. */
export function createPainter(canvas: HTMLCanvasElement): Painter | null {
  const settings: WebGLContextAttributes = { alpha: true, premultipliedAlpha: true, antialias: false, depth: false };
  const gl = attempt(() => canvas.getContext("webgl", settings), null);
  if (!gl || attempt(() => gl.isContextLost(), true)) return null;

  const undo: Undo[] = [];
  const free = () => {
    for (const each of undo.splice(0).reverse()) attempt(each, undefined);
  };
  const ready = attempt(() => {
    const program = gl.createProgram();
    undo.push(() => gl.deleteProgram(program));
    for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(kind);
      if (!shader) return null;
      undo.push(() => gl.deleteShader(shader));
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return null;
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    const buffer = gl.createBuffer();
    undo.push(() => gl.deleteBuffer(buffer));
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const at = gl.getAttribLocation(program, "a_at");
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 3, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    return { program, side: Math.min(Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)) || 4096, 8192) };
  }, null);
  if (!ready) {
    free();
    return null;
  }

  const places = new Map<string, WebGLUniformLocation | null>();
  const at = (name: string) => {
    if (!places.has(name)) places.set(name, gl.getUniformLocation(ready.program, name));
    return places.get(name) ?? null;
  };
  let laid = 0;
  let vertices = 0;

  const draw: Painter["paint"] = (look, moment, width, height, density) => {
    const fits = Math.min(density, Math.sqrt(MOST_PIXELS / (width * height)), ready.side / width, ready.side / height);
    const w = Math.max(1, Math.floor(width * fits));
    const h = Math.max(1, Math.floor(height * fits));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    if (laid !== look.count) {
      const data = ribbons(look.count);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      laid = look.count;
      vertices = data.length / 3;
    }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const [p0 = 0, p1 = 0, p2 = 0, p3 = 0] = moment.phases;
    gl.uniform2f(at("u_size"), w, h);
    gl.uniform1f(at("u_px"), fits);
    gl.uniform4f(at("u_phase"), p0, p1, p2, p3);
    gl.uniform4f(at("u_shape"), look.wave, look.spread, look.frequency, look.slant);
    gl.uniform4f(at("u_line"), look.weight, look.softness, look.thinning, look.seed);
    gl.uniform2f(at("u_loose"), look.loosenAt, look.loosenSpread);
    gl.uniform2f(at("u_sway"), moment.sway[0], moment.sway[1]);
    gl.uniform3f(at("u_part"), moment.part[0] * fits, moment.part[1] * fits, moment.part[2]);
    gl.uniform4f(at("u_near"), ...look.near);
    gl.uniform4f(at("u_far"), ...look.far);
    gl.uniform2f(at("u_tone"), look.brightness, look.edgeFade);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, vertices);
  };

  return {
    paint: (...args) => attempt(() => draw(...args), undefined),
    free() {
      free();
      attempt(() => gl.getExtension("WEBGL_lose_context")?.loseContext(), undefined);
    },
  };
}

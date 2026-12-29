/**
 * The dev and preview servers' Live2D routes: a Live2D model and Cubism
 * Core load from the operator's disk by path at run time, never from git or a bundle.
 *
 * - `VULPINE_VIGIL_LIVE2D_DIR=<folder>` serves the model folder (model3.json, moc3, textures, exp3, motion3, physics3,
 *   vtube.json) read-only at `/live2d/`, plus `/live2d/vulpine-live2d.json`, an index of what the folder holds.
 * - `VULPINE_VIGIL_LIVE2D_CORE=<file>` serves Live2D's Cubism Core for Web (live2dcubismcore.min.js; Live2D's
 *   proprietary runtime, fetched by the operator) at `/live2d-core/live2dcubismcore.min.js`.
 *
 * Unset, neither route answers and the portrait shows "no Live2D model set". Only files inside the folder are
 * served (a path that resolves outside it, through `..` or a link, is refused), only the model's file kinds, and only
 * to this machine: the dev server listens on the LAN (`host: true`), but a request from another address is not
 * answered (the model is the operator's own art).
 * Node only: vite.config.ts loads it; the page never imports it.
 */
import { createReadStream, readdirSync, realpathSync, statSync, type Dirent } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';
import type { Connect, Plugin } from 'vite';
// the extension: Vite's native config loader resolves a relative import only with it (as vite.config.ts's own)
import type { Live2DIndex } from './modelFiles.ts';
import { hasUnsafeControlOrInvisible, isUnsafeRelativePath } from '../portrait/webpSidecar.ts';

const LIVE2D_INDEX = 'vulpine-live2d.json';

const LIVE2D_DIR_ENV = 'VULPINE_VIGIL_LIVE2D_DIR';
const LIVE2D_CORE_ENV = 'VULPINE_VIGIL_LIVE2D_CORE';
const LIVE2D_ROUTE = '/live2d/';
const LIVE2D_CORE_ROUTE = '/live2d-core/live2dcubismcore.min.js';

const MIME_TYPES: ReadonlyMap<string, string> = new Map([
  ['.json', 'application/json'],
  ['.moc3', 'application/octet-stream'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
]);

const INDEX_DEPTH = 3;
const MAX_INDEX_FILES = 4096;
const MAX_INDEX_VISITED = 8192;
const MAX_URL_PATH_LENGTH = 512;
const MAX_DECODE_PASSES = 8;
const BYTE_RANGE_RE = /^bytes=(\d*)-(\d*)$/;

type MiddlewareReq = Parameters<Connect.NextHandleFunction>[0];
type MiddlewareRes = Parameters<Connect.NextHandleFunction>[1];
type ByteRangeResult =
  | { kind: 'full' }
  | { kind: 'partial'; start: number; end: number }
  | { kind: 'invalid' };
type WalkState = { visited: number };

function mimeTypeFor(filePath: string): string | null {
  return MIME_TYPES.get(extname(filePath).toLowerCase()) ?? null;
}

function readOwnEnv(env: Record<string, string | undefined>, key: string): string | undefined {
  return Object.hasOwn(env, key) ? env[key] : undefined;
}

function normalizeEnvPath(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || !raw || hasUnsafeControlOrInvisible(raw)) return null;
  return raw.replace(/^ +| +$/g, '') || null;
}

function isUnsafeSegment(part: string): boolean {
  return !part || part === '.' || part === '..' || part.startsWith('.');
}

function hasUnsafeSegments(relPath: string): boolean {
  if (!relPath || relPath.startsWith('/')) return true;
  return relPath.split('/').some(isUnsafeSegment);
}

function tryDecodeComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    // REASON: malformed percent-escapes fail closed in the initial decode and terminate extra decode probes
    return null;
  }
}

function hasNestedUnsafeEncoding(decoded: string): boolean {
  let current = decoded;
  for (let pass = 0; pass < MAX_DECODE_PASSES; pass += 1) {
    const next = tryDecodeComponent(current);
    if (next === null || next === current) return false;
    if (isUnsafeRelativePath(next) || hasUnsafeSegments(next)) return true;
    current = next;
  }
  const probe = tryDecodeComponent(current);
  return probe !== null && probe !== current;
}

function hasValidRawUrlPath(urlPath: string): boolean {
  return typeof urlPath === 'string' && Boolean(urlPath) && urlPath.length <= MAX_URL_PATH_LENGTH && !isUnsafeRelativePath(urlPath);
}

function decodeSafeRelativePath(urlPath: string): string | null {
  if (!hasValidRawUrlPath(urlPath)) return null;
  const decoded = tryDecodeComponent(urlPath);
  if (!decoded || isUnsafeRelativePath(decoded) || hasUnsafeSegments(decoded)) return null;
  return hasNestedUnsafeEncoding(decoded) ? null : decoded;
}

function isWithinBase(base: string, target: string): boolean {
  const prefix = base.endsWith(sep) ? base : base + sep;
  if (!target.startsWith(prefix)) return false;
  const rel = relative(base, target).split(sep).join('/');
  return !isUnsafeRelativePath(rel) && !hasUnsafeSegments(rel);
}

function resolveServedTarget(root: string, decoded: string): string | null {
  try {
    const base = realpathSync(root);
    const file = realpathSync(resolve(base, decoded));
    if (hasUnsafeControlOrInvisible(file) || !isWithinBase(base, file) || !mimeTypeFor(file)) return null;
    return statSync(file).isFile() ? file : null;
  } catch {
    // REASON: a missing file or a broken link is not served; the request falls through
    return null;
  }
}

function readDirSafe(dir: string): Dirent[] | null {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    // REASON: an unreadable subdirectory is skipped rather than failing the whole model index
    return null;
  }
}

function walkBudgetExhausted(depth: number, out: string[], state: WalkState): boolean {
  return depth > INDEX_DEPTH || out.length >= MAX_INDEX_FILES || state.visited >= MAX_INDEX_VISITED;
}

function visitWalkEntry(root: string, dir: string, depth: number, entry: Dirent, out: string[], state: WalkState): void {
  if (entry.name.startsWith('.') || entry.isSymbolicLink()) return;
  const full = join(dir, entry.name);
  const rel = relative(root, full).split(sep).join('/');
  if (isUnsafeRelativePath(rel) || hasUnsafeSegments(rel)) return;
  if (entry.isDirectory()) walk(root, full, depth + 1, out, state);
  else if (entry.isFile() && mimeTypeFor(rel)) out.push(rel);
}

function walk(root: string, dir: string, depth: number, out: string[], state: WalkState): void {
  if (walkBudgetExhausted(depth, out, state)) return;
  const entries = readDirSafe(dir);
  if (!entries) return;
  for (const entry of entries) {
    if (walkBudgetExhausted(depth, out, state)) return;
    state.visited += 1;
    visitWalkEntry(root, dir, depth, entry, out, state);
  }
}

function resolveReadableRoot(root: string): string | null {
  const cleanRoot = normalizeEnvPath(root);
  if (!cleanRoot) return null;
  try {
    const realRoot = realpathSync(cleanRoot);
    if (!statSync(realRoot).isDirectory()) return null;
    readdirSync(realRoot);
    return realRoot;
  } catch {
    // REASON: a folder that cannot be read is no model; the portrait says so
    return null;
  }
}

/** The index of a model folder: its model3.json (the shallowest), vtube.json, exp3, motion3 and physics3 files. */
export function live2dIndex(root: string, core: boolean): Live2DIndex | null {
  const realRoot = resolveReadableRoot(root);
  if (!realRoot) return null;
  const files: string[] = [];
  walk(realRoot, realRoot, 0, files, { visited: 0 });
  files.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  const ending = (suffix: string) => files.filter((file) => file.toLowerCase().endsWith(suffix));
  const model = ending('.model3.json')[0];
  if (!model) return null;
  return {
    model,
    vtube: ending('.vtube.json')[0] ?? null,
    expressions: ending('.exp3.json'),
    motions: ending('.motion3.json'),
    physics: ending('.physics3.json')[0] ?? null,
    core: core ? LIVE2D_CORE_ROUTE : null,
  };
}

/** The file a request path names inside `root`, or null when it is outside, missing, or not a model file kind. */
export function servedFile(root: string, urlPath: string): string | null {
  const cleanRoot = normalizeEnvPath(root);
  const decoded = decodeSafeRelativePath(urlPath);
  if (!cleanRoot || !decoded || !mimeTypeFor(decoded)) return null;
  return resolveServedTarget(cleanRoot, decoded);
}

function parseSuffixRange(endRaw: string, size: number): ByteRangeResult {
  const suffix = Number(endRaw);
  if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: 'invalid' };
  return { kind: 'partial', start: Math.max(0, size - suffix), end: size - 1 };
}

function parseBoundedRange(startRaw: string, endRaw: string, size: number): ByteRangeResult {
  const start = Number(startRaw);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return { kind: 'invalid' };
  if (!endRaw) return { kind: 'partial', start, end: size - 1 };
  const end = Number(endRaw);
  if (!Number.isSafeInteger(end) || end < start) return { kind: 'invalid' };
  return { kind: 'partial', start, end: Math.min(end, size - 1) };
}

function isValidRangeHeaderString(rangeHeader: unknown, size: number): rangeHeader is string {
  return typeof rangeHeader === 'string' && !hasUnsafeControlOrInvisible(rangeHeader) && Number.isSafeInteger(size) && size > 0;
}

function parseByteRange(rangeHeader: unknown, size: number): ByteRangeResult {
  if (rangeHeader === undefined || rangeHeader === '') return { kind: 'full' };
  if (!isValidRangeHeaderString(rangeHeader, size)) return { kind: 'invalid' };
  const match = BYTE_RANGE_RE.exec(rangeHeader.trim());
  if (!match) return { kind: 'invalid' };
  const [, startRaw, endRaw] = match;
  if (!startRaw && !endRaw) return { kind: 'invalid' };
  return startRaw ? parseBoundedRange(startRaw, endRaw, size) : parseSuffixRange(endRaw, size);
}

function readRangeHeader(req: MiddlewareReq): unknown {
  const headers = req.headers;
  return headers && typeof headers === 'object' && Object.hasOwn(headers, 'range') ? headers.range : undefined;
}

function setSecurityHeaders(res: MiddlewareRes): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

function pipeFileSlice(res: MiddlewareRes, file: string, start: number, end: number): void {
  const stream = createReadStream(file, { start, end });
  stream.on('error', () => {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.end();
    } else {
      res.destroy();
    }
  });
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.pipe(res);
}

function statFileSize(file: string): number | null {
  try {
    const stat = statSync(file);
    return stat.isFile() ? stat.size : null;
  } catch {
    // REASON: file disappeared or became unreadable between resolution and send
    return null;
  }
}

function sendRangeNotSatisfiable(res: MiddlewareRes, size: number): true {
  res.statusCode = 416;
  res.setHeader('Content-Range', `bytes */${size}`);
  res.end();
  return true;
}

function sendSatisfiableSlice(
  res: MiddlewareRes,
  file: string,
  type: string,
  method: string,
  size: number,
  range: { kind: 'full' } | { kind: 'partial'; start: number; end: number },
): true {
  const isPartial = range.kind === 'partial';
  const start = isPartial ? range.start : 0;
  const end = isPartial ? range.end : size - 1;
  const length = size === 0 ? 0 : end - start + 1;
  res.statusCode = isPartial ? 206 : 200;
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', String(length));
  if (isPartial) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  if (method === 'HEAD' || length === 0) {
    res.end();
    return true;
  }
  pipeFileSlice(res, file, start, end);
  return true;
}

function sendFile(req: MiddlewareReq, res: MiddlewareRes, file: string, type: string, method: string): boolean {
  const size = statFileSize(file);
  if (size === null) return false;
  const range = parseByteRange(readRangeHeader(req), size);
  setSecurityHeaders(res);
  res.setHeader('Accept-Ranges', 'bytes');
  if (range.kind === 'invalid') return sendRangeNotSatisfiable(res, size);
  return sendSatisfiableSlice(res, file, type, method, size, range);
}

/** Whether a request comes from this machine (the routes answer no other). */
export function fromLoopback(address: string | undefined): boolean {
  if (typeof address !== 'string') return false;
  const normalized = address.toLowerCase();
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === '::ffff:127.0.0.1';
}

function isAllowedJsFile(filePath: string): boolean {
  return !hasUnsafeControlOrInvisible(filePath) && extname(filePath).toLowerCase() === '.js';
}

function servedCoreFile(raw: string | null | undefined): string | null {
  const trimmed = normalizeEnvPath(raw);
  if (!trimmed || !isAllowedJsFile(trimmed)) return null;
  try {
    const file = realpathSync(trimmed);
    return isAllowedJsFile(file) && statSync(file).isFile() ? file : null;
  } catch {
    // REASON: a Core path that is not there is not served; the portrait says Cubism Core did not load
    return null;
  }
}

function sendIndex(res: MiddlewareRes, dir: string, rawCore: string | undefined, method: string): boolean {
  const index = live2dIndex(dir, servedCoreFile(rawCore) !== null);
  if (!index) return false;
  const body = JSON.stringify(index);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Length', String(Buffer.byteLength(body)));
  setSecurityHeaders(res);
  res.end(method === 'HEAD' ? undefined : body);
  return true;
}

function sendMethodNotAllowed(res: MiddlewareRes): void {
  res.statusCode = 405;
  res.setHeader('Allow', 'GET, HEAD');
  setSecurityHeaders(res);
  res.end();
}

function handleModelRoute(req: MiddlewareReq, res: MiddlewareRes, dir: string, rawCore: string | undefined, rest: string, method: string): boolean {
  if (rest === LIVE2D_INDEX) return sendIndex(res, dir, rawCore, method);
  const file = servedFile(dir, rest);
  if (!file) return false;
  const mime = mimeTypeFor(file);
  return mime ? sendFile(req, res, file, mime, method) : false;
}

function handleCoreRoute(req: MiddlewareReq, res: MiddlewareRes, rawCore: string | undefined, method: string): boolean {
  const coreFile = servedCoreFile(rawCore);
  return coreFile ? sendFile(req, res, coreFile, 'text/javascript', method) : false;
}

function resolveRouteKind(path: string, dir: string | null): 'core' | 'model' | null {
  if (path === LIVE2D_CORE_ROUTE) return 'core';
  if (dir && path.startsWith(LIVE2D_ROUTE)) return 'model';
  return null;
}

function requestMethod(req: MiddlewareReq): string {
  return (req.method ?? 'GET').toUpperCase();
}

function isAllowedMethod(method: string): boolean {
  return method === 'GET' || method === 'HEAD';
}

function dispatchMatchedRoute(
  kind: 'core' | 'model',
  req: MiddlewareReq,
  res: MiddlewareRes,
  dir: string | null,
  rawCore: string | undefined,
  path: string,
  method: string,
): boolean {
  if (kind === 'core') return handleCoreRoute(req, res, rawCore, method);
  return dir ? handleModelRoute(req, res, dir, rawCore, path.slice(LIVE2D_ROUTE.length), method) : false;
}

/**
 * Whether a Host header names this machine: localhost, a name under it, or an address. These routes run before Vite's
 * own host check, so a page on a name that merely resolves here (DNS rebinding) would otherwise read the model as its
 * own origin's file. No header at all is not a browser.
 */
function hostIsLocal(host: string | undefined): boolean {
  if (host === undefined) return true;
  const name = host.toLowerCase().replace(/:\d{1,5}$/, '');
  return name === 'localhost' || name.endsWith('.localhost') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(name) || /^\[[0-9a-f:.]+\]$/.test(name);
}

function handleLive2dRequest(
  req: MiddlewareReq,
  res: MiddlewareRes,
  next: Connect.NextFunction,
  dir: string | null,
  rawCore: string | undefined,
): void {
  if (!fromLoopback(req.socket?.remoteAddress) || !hostIsLocal(req.headers?.host)) return next();
  const path = (req.url ?? '').split('?')[0];
  const kind = resolveRouteKind(path, dir);
  if (!kind) return next();
  const method = requestMethod(req);
  if (!isAllowedMethod(method)) return sendMethodNotAllowed(res);
  if (!dispatchMatchedRoute(kind, req, res, dir, rawCore, path, method)) next();
}

/** The middleware for one environment (the folder and the core as the operator set them). */
function live2dMiddleware(env: Record<string, string | undefined>): Connect.NextHandleFunction {
  const dir = normalizeEnvPath(readOwnEnv(env, LIVE2D_DIR_ENV));
  const rawCore = readOwnEnv(env, LIVE2D_CORE_ENV);
  return (req, res, next) => {
    handleLive2dRequest(req, res, next, dir, rawCore);
  };
}

/** The Vite plugin: the two routes on `vite` (dev) and `vite preview`. */
export function live2dServe(env: Record<string, string | undefined> = process.env): Plugin {
  const middleware = live2dMiddleware(env);
  return {
    name: 'vulpine-vigil-live2d',
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  };
}

// The page a browser opens to reach a gateway's door. It takes a door link from its own
// URL fragment (which a browser never sends to the server this page came from), pairs this browser's key with the
// gateway, and keeps the pairing in this origin's storage. It is plain DOM with no framework: the same built file
// is served by Vigil on the gateway's own machine and by a hosted https origin, and it holds no secret and no
// address of its own.
//
// A link may pair a passkey in place of this browser's own key. The page then asks
// first (a browser wants a click before it shows a passkey prompt), and every later connect is confirmed the same way.
import { cleanDisplayText } from '../displaySanitize';
import { safeMonoNowMs, safeWallNowMs } from '../safeClock';
import {
  DoorError,
  DoorVoice,
  doorLinkAsksPasskey,
  doorRecord,
  doorSupport,
  forgetDoor,
  gatewayTag,
  takeDoorLink,
  type DoorRecord,
} from '@voidfab/vulpine-voice-client/reach/door';

const MISSING: ReadonlyMap<string, string> = new Map([
  ['secure-context', 'This page must be opened over https, or on the gateway’s own machine.'],
  ['webtransport', 'This browser cannot open the connection.'],
  ['webcrypto', 'This browser cannot hold a key for this page.'],
  ['storage', 'This browser will not let this page keep a pairing.'],
]);

const REFUSED: ReadonlyMap<string, string> = new Map([
  ['bad-link', 'This link is not complete. Ask for a new one.'],
  ['unsigned-link', 'This link was changed on the way. Ask for a new one.'],
  ['another-gateway', 'This browser is paired with another gateway. Forget it first.'],
  ['not-paired', 'This browser is not paired. Ask for a pairing link.'],
  ['unknown', 'This link was already used. Ask for a new one.'],
  ['expired', 'This link is too old. Ask for a new one.'],
  ['already-paired', 'A device with this name is already paired.'],
  ['unreachable', 'The gateway did not answer from this network.'],
  ['pins-expired', 'This browser’s pairing is too old. Ask for a new link.'],
  ['unpaired', 'The gateway no longer knows this browser. Ask for a pairing link.'],
  ['key-storage', 'This browser will not keep a key for this page, so it cannot be paired.'],
  // The browser has no WebTransport and the gateway serves no WebRTC door.
  ['webtransport', 'This browser cannot connect to this gateway. Try another browser.'],
  ['no-passkey', 'This browser cannot use a passkey on this page.'],
  ['passkey-canceled', 'The passkey was not confirmed.'],
  ['passkey-key', 'The gateway cannot use this kind of passkey.'],
  ['passkey-off', 'This link does not pair a passkey. Ask for a new one.'],
  ['passkey-needed', 'This link pairs a passkey. Ask for a new one.'],
  ['passkey-invalid', 'The gateway cannot use this kind of passkey.'],
  ['proof', 'The gateway did not accept this browser.'],
]);

const NOT_PAIRED_LINE = REFUSED.get('not-paired') ?? '';
const PASSKEY_PROMPT_LINE = 'Your browser will ask you to confirm.';

interface DoorElements {
  state: HTMLElement;
  detail: HTMLElement;
  check: HTMLElement;
  forget: HTMLElement;
  passkey: HTMLElement;
}

export interface DoorPageDeps {
  doorSupport: () => string[];
  doorRecord: () => Promise<DoorRecord | null>;
  doorLinkAsksPasskey: (fragment: string) => boolean;
  takeDoorLink: (fragment: string, signal: AbortSignal) => Promise<DoorRecord>;
  openVoice: (signal: AbortSignal) => Promise<{ close: () => void }>;
  forgetDoor: () => Promise<void>;
  readFragment: () => string;
  clearFragment: () => void;
  now: () => number;
}

interface LocationLike {
  href: string;
  pathname: string;
  search: string;
}

interface HistoryLike {
  replaceState: (data: unknown, unused: string, url?: string | URL | null) => void;
}

interface DoorControllerState {
  disposed: boolean;
  actionGen: number;
  activeAbort: AbortController | null;
  pendingPasskeyFragment: string | null;
}

function element(doc: Document, id: string): HTMLElement {
  const found = doc.getElementById(id);
  if (found === null) throw new Error(`#${id} is missing`);
  return found;
}

function collectElements(doc: Document): DoorElements {
  return {
    state: element(doc, 'state'),
    detail: element(doc, 'detail'),
    check: element(doc, 'check'),
    forget: element(doc, 'forget'),
    passkey: element(doc, 'passkey'),
  };
}

export function formatDoorError(err: unknown): string {
  if (!(err instanceof DoorError)) return 'Something went wrong on this page.';
  const rawWord = typeof err.word === 'string' ? err.word : '';
  const known = REFUSED.get(rawWord);
  if (known !== undefined) return known;
  return `The gateway refused: ${cleanDisplayText(rawWord) || 'unknown'}.`;
}

function formatMissingSupport(missing: readonly string[]): string {
  const first = missing[0];
  return typeof first === 'string' ? MISSING.get(first) ?? '' : '';
}

function formatPairedLabel(label: unknown): string {
  const clean = typeof label === 'string' ? cleanDisplayText(label) : '';
  return clean || 'this browser';
}

function safeGatewayTag(record: DoorRecord): string {
  try {
    const gateway = record.pins?.gateway;
    if (!(gateway instanceof Uint8Array) || gateway.length === 0) return 'unknown';
    return cleanDisplayText(gatewayTag(record.pins)) || 'unknown';
  } catch {
    // REASON: corrupted stored door pins degrade safely to an unknown gateway tag
    return 'unknown';
  }
}

export function formatElapsedMs(startedAt: number, finishedAt: number): number {
  const delta = finishedAt - startedAt;
  return Number.isFinite(delta) && delta > 0 ? Math.round(delta) : 0;
}

function buildCleanUrl(loc: LocationLike): string {
  try {
    const parsed = new URL(loc.href);
    parsed.hash = '';
    const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    if (isHttp && !parsed.pathname.startsWith('//')) return `${parsed.pathname}${parsed.search}`;
    return parsed.href;
  } catch {
    // REASON: non-standard or opaque locations fall back to pathname + search when safe
    const candidate = `${loc.pathname}${loc.search}`;
    return candidate.startsWith('//') ? '/' : candidate;
  }
}

export function clearLocationFragment(loc: LocationLike, hist: HistoryLike): void {
  try {
    hist.replaceState(null, '', buildCleanUrl(loc));
  } catch {
    // REASON: sandboxed or opaque origins may reject history.replaceState with SecurityError
  }
}

function isRetryablePasskeyError(err: unknown): boolean {
  return err instanceof DoorError && (err.word === 'passkey-canceled' || err.word === 'unreachable');
}

function safeAbort(controller: AbortController | null): void {
  if (controller === null) return;
  try {
    controller.abort();
  } catch {
    // REASON: abort teardown must not interrupt newer door actions or pagehide cleanup
  }
}

function closeVoiceSafely(voice: { close: () => void }): void {
  try {
    voice.close();
  } catch {
    // REASON: closing a checked DoorVoice handle must not trigger an unhandled rejection
  }
}

function currentTimestamp(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? safeMonoNowMs() : safeWallNowMs();
}

function defaultDoorDeps(): DoorPageDeps {
  return {
    doorSupport: () => doorSupport(),
    doorRecord: () => doorRecord(),
    doorLinkAsksPasskey: (fragment) => doorLinkAsksPasskey(fragment),
    takeDoorLink: (fragment, signal) => takeDoorLink(fragment, { signal }),
    openVoice: (signal) => DoorVoice.open({}, { signal }),
    forgetDoor: () => forgetDoor(),
    readFragment: () => (typeof location !== 'undefined' && typeof location.hash === 'string' ? location.hash : ''),
    clearFragment: () => {
      if (typeof location !== 'undefined' && typeof history !== 'undefined') clearLocationFragment(location, history);
    },
    now: currentTimestamp,
  };
}

function showMessage(els: DoorElements, title: string, line = ''): void {
  els.state.textContent = title;
  els.detail.textContent = line;
}

function applyPaired(els: DoorElements, ctx: DoorControllerState, record: DoorRecord): void {
  ctx.pendingPasskeyFragment = null;
  els.passkey.hidden = true;
  showMessage(els, `Paired as ${formatPairedLabel(record.label)}`, `Gateway ${safeGatewayTag(record)}`);
  els.check.hidden = false;
  els.forget.hidden = false;
}

function beginAction(ctx: DoorControllerState): { gen: number; signal: AbortSignal } {
  safeAbort(ctx.activeAbort);
  ctx.actionGen += 1;
  const controller = new AbortController();
  ctx.activeAbort = controller;
  return { gen: ctx.actionGen, signal: controller.signal };
}

function isCurrentAction(ctx: DoorControllerState, gen: number): boolean {
  return !ctx.disposed && gen === ctx.actionGen;
}

function finishAction(ctx: DoorControllerState, gen: number): void {
  if (gen === ctx.actionGen) ctx.activeAbort = null;
}

async function runCheck(els: DoorElements, ctx: DoorControllerState, deps: DoorPageDeps): Promise<void> {
  if (ctx.disposed) return;
  const { gen, signal } = beginAction(ctx);
  const began = deps.now();
  showMessage(els, 'Connecting', '');
  try {
    const voice = await deps.openVoice(signal);
    closeVoiceSafely(voice);
    if (!isCurrentAction(ctx, gen)) return;
    showMessage(els, 'Connected', `The gateway answered in ${formatElapsedMs(began, deps.now())} ms.`);
  } catch (err) {
    if (!isCurrentAction(ctx, gen)) return;
    showMessage(els, 'Not connected', formatDoorError(err));
  } finally {
    finishAction(ctx, gen);
  }
}

async function runForget(els: DoorElements, ctx: DoorControllerState, deps: DoorPageDeps): Promise<void> {
  if (ctx.disposed) return;
  const { gen } = beginAction(ctx);
  ctx.pendingPasskeyFragment = null;
  els.passkey.hidden = true;
  try {
    await deps.forgetDoor();
    if (!isCurrentAction(ctx, gen)) return;
    els.check.hidden = true;
    els.forget.hidden = true;
    showMessage(els, 'Not paired', NOT_PAIRED_LINE);
  } catch (err) {
    if (!isCurrentAction(ctx, gen)) return;
    showMessage(els, 'Not paired', formatDoorError(err));
  } finally {
    finishAction(ctx, gen);
  }
}

function handlePasskeyFailure(els: DoorElements, ctx: DoorControllerState, err: unknown): void {
  const retry = isRetryablePasskeyError(err);
  if (!retry) ctx.pendingPasskeyFragment = null;
  showMessage(els, retry ? 'Create a passkey' : 'Not paired', formatDoorError(err));
  els.passkey.hidden = !retry;
}

async function runPasskey(els: DoorElements, ctx: DoorControllerState, deps: DoorPageDeps): Promise<void> {
  if (ctx.disposed || ctx.pendingPasskeyFragment === null || els.passkey.hidden) return;
  const fragment = ctx.pendingPasskeyFragment;
  const { gen, signal } = beginAction(ctx);
  els.passkey.hidden = true;
  showMessage(els, 'Pairing', '');
  try {
    const record = await deps.takeDoorLink(fragment, signal);
    if (isCurrentAction(ctx, gen)) applyPaired(els, ctx, record);
  } catch (err) {
    if (isCurrentAction(ctx, gen)) handlePasskeyFailure(els, ctx, err);
  } finally {
    finishAction(ctx, gen);
  }
}

async function startWithFragment(
  els: DoorElements,
  ctx: DoorControllerState,
  deps: DoorPageDeps,
  fragment: string,
  gen: number,
  signal: AbortSignal,
): Promise<void> {
  // The link may hold a one-use invitation: it leaves the address bar and the history before anything else.
  deps.clearFragment();
  if (deps.doorLinkAsksPasskey(fragment)) {
    const existing = await deps.doorRecord();
    if (!isCurrentAction(ctx, gen)) return;
    if (existing === null) {
      // A passkey link waits for a click. The link stays in memory while its invitation is unspent.
      ctx.pendingPasskeyFragment = fragment;
      showMessage(els, 'Create a passkey', PASSKEY_PROMPT_LINE);
      els.passkey.hidden = false;
      return;
    }
  }
  showMessage(els, 'Pairing', '');
  const record = await deps.takeDoorLink(fragment, signal);
  if (isCurrentAction(ctx, gen)) applyPaired(els, ctx, record);
}

async function showStoredPairing(
  els: DoorElements,
  ctx: DoorControllerState,
  deps: DoorPageDeps,
  gen: number,
): Promise<void> {
  const record = await deps.doorRecord();
  if (!isCurrentAction(ctx, gen)) return;
  if (record === null) showMessage(els, 'Not paired', NOT_PAIRED_LINE);
  else applyPaired(els, ctx, record);
}

async function runStart(els: DoorElements, ctx: DoorControllerState, deps: DoorPageDeps): Promise<void> {
  if (ctx.disposed) return;
  const { gen, signal } = beginAction(ctx);
  try {
    const missing = deps.doorSupport();
    if (missing.length > 0) {
      showMessage(els, 'This browser cannot connect', formatMissingSupport(missing));
      return;
    }
    const fragment = deps.readFragment();
    if (fragment.length > 1) await startWithFragment(els, ctx, deps, fragment, gen, signal);
    else await showStoredPairing(els, ctx, deps, gen);
  } catch (err) {
    if (isCurrentAction(ctx, gen)) showMessage(els, 'Not paired', formatDoorError(err));
  } finally {
    finishAction(ctx, gen);
  }
}

export function mountDoorPage(doc: Document, deps: DoorPageDeps = defaultDoorDeps()): { dispose: () => void } {
  const els = collectElements(doc);
  const ctx: DoorControllerState = { disposed: false, actionGen: 0, activeAbort: null, pendingPasskeyFragment: null };
  const onCheck = () => { void runCheck(els, ctx, deps); };
  const onForget = () => { void runForget(els, ctx, deps); };
  const onPasskey = () => { void runPasskey(els, ctx, deps); };
  const view = doc.defaultView;
  const dispose = () => {
    if (ctx.disposed) return;
    ctx.disposed = true;
    ctx.pendingPasskeyFragment = null;
    ctx.actionGen += 1;
    safeAbort(ctx.activeAbort);
    ctx.activeAbort = null;
    els.check.removeEventListener('click', onCheck);
    els.forget.removeEventListener('click', onForget);
    els.passkey.removeEventListener('click', onPasskey);
    view?.removeEventListener('pagehide', dispose);
  };
  els.check.addEventListener('click', onCheck);
  els.forget.addEventListener('click', onForget);
  els.passkey.addEventListener('click', onPasskey);
  view?.addEventListener('pagehide', dispose);
  void runStart(els, ctx, deps);
  return { dispose };
}

if (typeof document !== 'undefined' && document.getElementById('state') !== null) {
  mountDoorPage(document);
}

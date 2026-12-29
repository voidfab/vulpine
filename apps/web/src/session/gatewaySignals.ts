import type { AvatarForwardedEvent } from '@voidfab/vulpine-voice-client';
import {
  CLOSED_MOUTH,
  nextPanelPendingChange,
  readToolActivity,
  type MouthReading,
  type PanelPendingState,
  type ToolActivityState,
} from '@voidfab/vulpine-voice-client/presentation';
import {
  boundedExpiryDelayMs,
  createBoundedExpiryController,
  createRelativeTimeoutController,
  doorFromToolActivity,
  nextWireNoticeExpiryMs as nextSharedWireNoticeExpiryMs,
  readWireNotices,
  type BoundedExpiryClock,
  type WireNoticeReading,
  type WireNotices,
} from '@voidfab/vulpine-voice-ui-state';
import { safeMonoNowMs, safeWallNowMs } from '../safeClock';
import { cleanDisplayText } from '../displaySanitize';
import type { AvatarActionPayload } from '../portrait/avatarRequest';
import { isPlainObject, ownProp } from '../portrait/webpSidecar';
import type { VigilPhase } from '../services/gatewayClient';
import {
  answersAvatarSend,
  AVATAR_ANSWER_MS,
  avatarForwardedStatus,
  avatarQuietStatus,
  avatarRefusedStatus,
  avatarRoutedStatus,
  avatarSendName,
  avatarSentStatus,
  avatarUnsentStatus,
  type AvatarSendStatus,
} from './avatarSend';
import { cueNoticeDecayMs, type CueNotice } from './cueNotices';

export {
  effectiveLinkClockMs,
  initialLinkClockAnchor,
  reconcileLinkClockAnchor,
  type LinkClockAnchor,
} from '@voidfab/vulpine-voice-ui-state';

/** What Vigil shows of the
 * wire. The door's word comes from the Client Core's `ToolActivityState.code`
 * (the refused receipt's typed code), not from a second door state kept
 * beside it; the banner, the ended read and the position line from the shared
 * view-model. */
export function vigilWireReading(wire: WireNotices, toolActivity: ToolActivityState, nowMs: number): WireNoticeReading {
  return { ...readWireNotices(wire, nowMs, 'Vigil'), door: doorFromToolActivity(toolActivity, nowMs) };
}

export function nextWireNoticeExpiryMs(
  wire: WireNotices,
  toolActivity: ToolActivityState | null,
  nowMs: number,
): number | null {
  if (!Number.isFinite(nowMs)) return null;
  const wireWithoutDoor = isPlainObject(wire) ? { ...wire, door: null } : wire;
  let earliest = nextSharedWireNoticeExpiryMs(wireWithoutDoor, nowMs);
  const considerExpiry = (expiry: number) => {
    if (!Number.isFinite(expiry) || expiry <= nowMs) return;
    if (earliest === null || expiry < earliest) earliest = expiry;
  };
  if (toolActivity) {
    if (toolActivity.until !== 0 && readToolActivity(toolActivity, nowMs).tone !== null) {
      considerExpiry(toolActivity.until);
    }
    if (doorFromToolActivity(toolActivity, nowMs) !== null) {
      considerExpiry(toolActivity.errorUntil);
    }
  }
  return earliest;
}

export type WireNoticeExpiryClock = BoundedExpiryClock;

export type WireNoticeExpiryController = {
  sync: (connected: boolean, wire: WireNotices, toolActivity: ToolActivityState | null) => void;
  dispose: () => void;
};

export function createWireNoticeExpiryController(
  onExpire: () => void,
  clock?: WireNoticeExpiryClock,
): WireNoticeExpiryController {
  const controller = createBoundedExpiryController(onExpire, clock);
  const now = clock ? clock.now : safeWallNowMs;

  return {
    sync: (connected, wire, toolActivity) => {
      if (!connected) {
        controller.clear();
        return;
      }
      const nowMs = now();
      controller.sync(nextWireNoticeExpiryMs(wire, toolActivity, nowMs), nowMs);
    },
    dispose: () => controller.dispose(),
  };
}

export type PanelPendingExpiryController = {
  sync: (panelPending: PanelPendingState, renderedAtMs?: number) => void;
  dispose: () => void;
};

export function createPanelPendingExpiryController(
  onExpire: () => void,
  clock?: WireNoticeExpiryClock,
  maxDelayMs?: number,
): PanelPendingExpiryController {
  let disposed = false;
  const controller = createBoundedExpiryController(onExpire, clock, maxDelayMs);
  const now = clock ? clock.now : safeWallNowMs;
  return {
    sync: (panelPending, renderedAtMs) => {
      if (disposed) {
        controller.clear();
        return;
      }
      const nowMs = now();
      if (renderedAtMs !== undefined && Number.isFinite(renderedAtMs)) {
        const renderedNext = nextPanelPendingChange(panelPending, renderedAtMs);
        if (
          renderedNext !== null &&
          Number.isFinite(nowMs) &&
          boundedExpiryDelayMs(renderedNext, nowMs, maxDelayMs) === null
        ) {
          controller.clear();
          onExpire();
          return;
        }
      }
      controller.sync(nextPanelPendingChange(panelPending, nowMs), nowMs);
    },
    dispose: () => {
      disposed = true;
      controller.dispose();
    },
  };
}

export type BoundedDeadlineController = {
  sync: (expiresAtMs: number | null) => void;
  dispose: () => void;
};

export function createBoundedDeadlineController(
  onExpire: () => void,
  clock?: WireNoticeExpiryClock,
  maxDelayMs?: number,
): BoundedDeadlineController {
  let activeExpiresAtMs: number | null = null;
  let disposed = false;
  const now = clock ? clock.now : safeWallNowMs;
  const controller = createBoundedExpiryController(
    () => {
      if (disposed || activeExpiresAtMs === null) return;
      const nowMs = now();
      if (boundedExpiryDelayMs(activeExpiresAtMs, nowMs, maxDelayMs) === null) {
        activeExpiresAtMs = null;
        onExpire();
        return;
      }
      controller.sync(activeExpiresAtMs, nowMs);
    },
    clock,
    maxDelayMs,
  );

  return {
    sync: (expiresAtMs) => {
      if (disposed || expiresAtMs === null) {
        activeExpiresAtMs = null;
        controller.clear();
        return;
      }
      const nowMs = now();
      if (boundedExpiryDelayMs(expiresAtMs, nowMs, maxDelayMs) === null) {
        activeExpiresAtMs = null;
        controller.clear();
        onExpire();
        return;
      }
      activeExpiresAtMs = expiresAtMs;
      controller.sync(expiresAtMs, nowMs);
    },
    dispose: () => {
      disposed = true;
      activeExpiresAtMs = null;
      controller.dispose();
    },
  };
}

export type CueNoticeDecayController = Readonly<{
  sync: (cueNotice: CueNotice | null) => void;
  dispose: () => void;
}>;

export function createCueNoticeDecayController(
  onClear: () => void,
  clock?: WireNoticeExpiryClock,
): CueNoticeDecayController {
  const timer = createRelativeTimeoutController(clock);
  let activeCue: CueNotice | null = null;
  let disposed = false;

  return {
    sync: (cueNotice) => {
      if (disposed || cueNotice === null) {
        activeCue = null;
        timer.clear();
        return;
      }
      if (cueNotice === activeCue && timer.active()) return;
      activeCue = cueNotice;
      timer.arm(cueNoticeDecayMs(cueNotice), () => {
        if (disposed || activeCue !== cueNotice) return;
        activeCue = null;
        onClear();
      });
    },
    dispose: () => {
      disposed = true;
      activeCue = null;
      timer.dispose();
    },
  };
}

export const AUTO_MIC_MOUNT_DELAY_MS = 300;

export type MicrophoneTimerClock = BoundedExpiryClock;

export type MicrophoneTimerController = Readonly<{
  scheduleMount: (onFire: () => void, delayMs?: number) => void;
  scheduleResumeUntil: (notBeforeMs: number, onFire: () => void) => boolean;
  cancelAll: () => void;
  dispose: () => void;
}>;

const defaultMonoNow = () => (typeof performance !== 'undefined' ? safeMonoNowMs() : safeWallNowMs());

export function createMicrophoneTimerController(
  clock?: MicrophoneTimerClock,
): MicrophoneTimerController {
  const mountTimer = createRelativeTimeoutController(clock);
  const resumeTimer = createRelativeTimeoutController(clock);
  const now = clock ? clock.now : defaultMonoNow;
  let disposed = false;

  return {
    scheduleMount: (onFire, delayMs = AUTO_MIC_MOUNT_DELAY_MS) => {
      if (disposed) return;
      resumeTimer.clear();
      const safeDelayMs = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : AUTO_MIC_MOUNT_DELAY_MS;
      mountTimer.arm(safeDelayMs, () => {
        if (!disposed) onFire();
      });
    },
    scheduleResumeUntil: (notBeforeMs, onFire) => {
      mountTimer.clear();
      if (disposed || !Number.isFinite(notBeforeMs)) {
        resumeTimer.clear();
        return false;
      }
      const delayMs = notBeforeMs - now();
      if (!Number.isFinite(delayMs) || delayMs <= 0) {
        resumeTimer.clear();
        return false;
      }
      resumeTimer.arm(delayMs, () => {
        if (!disposed) onFire();
      });
      return true;
    },
    cancelAll: () => {
      mountTimer.clear();
      resumeTimer.clear();
    },
    dispose: () => {
      disposed = true;
      mountTimer.dispose();
      resumeTimer.dispose();
    },
  };
}

export const PLAYBACK_LEVEL_SAMPLE_MS = 33;

export type PlaybackLevelSource = Readonly<{
  getLevel: () => number;
  getMouth: () => MouthReading | null | undefined;
}>;

export type PlaybackLevelSamplerClock<THandle = ReturnType<typeof setInterval>> = Readonly<{
  setInterval: (fn: () => void, ms: number) => THandle;
  clearInterval: (handle: THandle) => void;
}>;

export type PlaybackLevelSamplerController = Readonly<{
  sync: (playbackLive: boolean, player: PlaybackLevelSource | undefined, bindGeneration?: number) => void;
  dispose: () => void;
}>;

function readPlaybackLevel(player: PlaybackLevelSource): number {
  try {
    const raw = player.getLevel();
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  } catch {
    // REASON: a closed or detached audio player must degrade to silence rather than throw in the sampler
    return 0;
  }
}

function readPlaybackMouth(player: PlaybackLevelSource): MouthReading {
  try {
    return player.getMouth() ?? CLOSED_MOUTH;
  } catch {
    // REASON: a closed or detached audio player must degrade to closed mouth rather than throw
    return CLOSED_MOUTH;
  }
}

function makeIntervalArmer<THandle>(
  clock?: PlaybackLevelSamplerClock<THandle>,
): (fn: () => void, ms: number) => () => void {
  if (clock) {
    return (fn, ms) => {
      const handle = clock.setInterval(fn, ms);
      return () => clock.clearInterval(handle);
    };
  }
  return (fn, ms) => {
    const handle = globalThis.setInterval(fn, ms);
    return () => globalThis.clearInterval(handle);
  };
}

export function createPlaybackLevelSamplerController<THandle = ReturnType<typeof setInterval>>(
  onLevel: (level: number) => void,
  onMouth: (mouth: MouthReading) => void,
  clock?: PlaybackLevelSamplerClock<THandle>,
  intervalMs = PLAYBACK_LEVEL_SAMPLE_MS,
): PlaybackLevelSamplerController {
  const safeIntervalMs = Number.isFinite(intervalMs) && intervalMs >= 1 ? Math.floor(intervalMs) : PLAYBACK_LEVEL_SAMPLE_MS;
  const armInterval = makeIntervalArmer(clock);
  let disposed = false;
  let activeEpoch = 0;
  let clearActiveTimer: (() => void) | null = null;
  let activePlayer: PlaybackLevelSource | null = null;
  let activeGeneration = 0;

  const stopTimer = () => {
    const clear = clearActiveTimer;
    clearActiveTimer = null;
    activePlayer = null;
    if (clear !== null) {
      try {
        clear();
      } catch {
        // REASON: clearing an interval on teardown must not abort unmount or rebind
      }
    }
  };

  const resetOutput = () => {
    if (disposed) return;
    onLevel(0);
    if (disposed) return;
    onMouth(CLOSED_MOUTH);
  };

  const isCurrent = (epoch: number, player: PlaybackLevelSource) =>
    !disposed && epoch === activeEpoch && activePlayer === player;

  const isSameBinding = (player: PlaybackLevelSource, bindGeneration: number) =>
    clearActiveTimer !== null && activePlayer === player && activeGeneration === bindGeneration;

  const stopForInactive = (bindGeneration: number) => {
    activeEpoch += 1;
    stopTimer();
    activeGeneration = bindGeneration;
    resetOutput();
  };

  const bindPlayer = (player: PlaybackLevelSource, bindGeneration: number) => {
    activeEpoch += 1;
    const epoch = activeEpoch;
    stopTimer();
    activePlayer = player;
    activeGeneration = bindGeneration;
    const sample = () => {
      if (!isCurrent(epoch, player)) return;
      const level = readPlaybackLevel(player);
      const mouth = readPlaybackMouth(player);
      if (!isCurrent(epoch, player)) return;
      onLevel(level);
      if (!isCurrent(epoch, player)) return;
      onMouth(mouth);
    };
    sample();
    if (!isCurrent(epoch, player)) return;
    clearActiveTimer = armInterval(sample, safeIntervalMs);
  };

  return {
    sync: (playbackLive, player, bindGeneration = 0) => {
      if (disposed) {
        stopTimer();
        return;
      }
      if (!playbackLive || !player) {
        stopForInactive(bindGeneration);
        return;
      }
      if (isSameBinding(player, bindGeneration)) return;
      bindPlayer(player, bindGeneration);
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      activeEpoch += 1;
      stopTimer();
    },
  };
}

export type AvatarSendController = Readonly<{
  pending: () => string | null;
  begin: (name: string) => void;
  settle: (status: AvatarSendStatus) => void;
  handleRouted: (action: AvatarActionPayload) => boolean;
  handleForwarded: (event: AvatarForwardedEvent) => boolean;
  handleRefused: (code: string, message: string) => boolean;
  retirePending: () => boolean;
  dispose: () => void;
}>;

export function createAvatarSendController(
  onStatus: (status: AvatarSendStatus) => void,
  clock?: WireNoticeExpiryClock,
  timeoutMs = AVATAR_ANSWER_MS,
): AvatarSendController {
  const timer = createRelativeTimeoutController(clock);
  const safeTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs >= 1 ? Math.ceil(timeoutMs) : AVATAR_ANSWER_MS;
  let pendingName: string | null = null;
  let disposed = false;

  const settle = (status: AvatarSendStatus) => {
    timer.clear();
    pendingName = null;
    if (!disposed) onStatus(status);
  };

  return {
    pending: () => pendingName,
    begin: (name) => {
      timer.clear();
      if (disposed) return;
      pendingName = name;
      onStatus(avatarSentStatus(name));
      if (disposed || pendingName !== name || timer.active()) return;
      timer.arm(safeTimeoutMs, () => {
        if (!disposed && pendingName === name) {
          settle(avatarQuietStatus(name));
        }
      });
    },
    settle,
    handleRouted: (action) => {
      if (disposed || !answersAvatarSend(pendingName, action)) return false;
      settle(avatarRoutedStatus(avatarSendName(action)));
      return true;
    },
    handleForwarded: (event) => {
      if (disposed || pendingName === null) return false;
      settle(avatarForwardedStatus(pendingName, event));
      return true;
    },
    handleRefused: (code, message) => {
      if (disposed || pendingName === null) return false;
      settle(avatarRefusedStatus(pendingName, code, message));
      return true;
    },
    retirePending: () => {
      if (disposed || pendingName === null) return false;
      settle(avatarUnsentStatus(pendingName));
      return true;
    },
    dispose: () => {
      disposed = true;
      pendingName = null;
      timer.dispose();
    },
  };
}

// What Vigil takes from the gateway's presence, chips and redraw
// snapshot — the same signals the Mac app reads, in Vigil's words.

export type VigilNotice = {
  id: number;
  kind: 'radio' | 'alarm';
  tone: 'armed' | 'ok' | 'lost' | 'info';
  text: string;
  /** What tapping the chip does (the gateway declared it); a "Run it" key shows while set. */
  action?: VigilChipAction;
};

/** The tap actions Vigil draws (the protocol's ChipAction). */
export type VigilChipAction = 'run_as_turn';

type WireChip = { id: number; kind: string; text_key: string; tone: string; seq: number; action?: string | null };

/** The gateway's five presence states are Vigil phases one to one. */
export function vigilPhaseFromPresence(phase: unknown): VigilPhase | null {
  if (phase === 'idle' || phase === 'listening' || phase === 'armed' || phase === 'thinking' || phase === 'speaking') return phase;
  return null;
}

// Vigil's sentences for the gateway's closed chip keys (Glyph shouts them in
// capitals; Vigil's subtitle lines are sentences).
const CHIP_TEXT: Record<string, string> = {
  go_ahead: 'Fox nine. Go ahead.',
  roger: 'Roger.',
  cancelled: 'Cancelled.',
  session_closed: 'Over and out. Session closed.',
  too_long: 'Too long. Say it again.',
  request_lost: 'Request lost. Say it again.',
  too_far: 'Too far away. Come closer.',
  alarm_ringing: 'Alarm. Say OK, snooze or cancel.',
  alarm_acked: 'Alarm off.',
  alarm_snoozed: 'Snoozed.',
  alarm_cancelled: 'Alarm cancelled.',
  alarm_expired: 'Alarm expired.',
  // "I was talking to you": labeled; with the words kept, the chip offers to run them.
  missed_address: 'Got it. That was for me.',
  missed_address_offer: 'Got it. Run what you said?',
  missed_address_expired: 'Too late. Say it again.',
};

function chipSentence(textKey: string): string {
  const known = Object.hasOwn(CHIP_TEXT, textKey) ? CHIP_TEXT[textKey] : undefined;
  if (known) return known;
  const words = cleanDisplayText(textKey).replace(/_/g, ' ').trim();
  if (!words) return '';
  const [first, ...rest] = Array.from(words);
  return first ? `${first.toUpperCase()}${rest.join('')}.` : '';
}

function isSafeChipId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0);
}

const stringOr = (value: unknown, fallback: string): string => (typeof value === 'string' ? value : fallback);
const finiteSeqOrNegInf = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;

function readWireChip(value: unknown): WireChip | null {
  const id = ownProp(value, 'id');
  const kind = ownProp(value, 'kind');
  const textKey = ownProp(value, 'text_key');
  if (!isSafeChipId(id) || typeof kind !== 'string' || typeof textKey !== 'string') return null;
  const rawAction = ownProp(value, 'action');
  return {
    id,
    kind,
    text_key: textKey,
    tone: stringOr(ownProp(value, 'tone'), 'info'),
    seq: finiteSeqOrNegInf(ownProp(value, 'seq')),
    action: typeof rawAction === 'string' ? rawAction : null,
  };
}

/** A radio or alarm chip as the frame's notice line; a mood chip is not a notice. */
export function noticeFromChip(chip: unknown): VigilNotice | null {
  const parsed = readWireChip(chip);
  if (!parsed || parsed.kind === 'mood') return null;
  const tone = parsed.tone === 'armed' || parsed.tone === 'ok' || parsed.tone === 'lost' ? parsed.tone : 'info';
  const notice: VigilNotice = { id: parsed.id, kind: parsed.kind === 'alarm' ? 'alarm' : 'radio', tone, text: chipSentence(parsed.text_key) };
  return parsed.action === 'run_as_turn' ? { ...notice, action: parsed.action } : notice;
}

/** Once the tap went out the notice stops offering it (the gateway runs it once either way). */
export function noticeAfterTap(current: VigilNotice | null, tappedId: unknown): VigilNotice | null {
  if (!current || !isSafeChipId(tappedId)) return current;
  const currentId = ownProp(current, 'id');
  const currentAction = ownProp(current, 'action');
  if (!isSafeChipId(currentId) || !Object.is(currentId, tappedId) || currentAction === undefined) {
    return current;
  }
  try {
    const { action: _action, ...shown } = current;
    return shown;
  } catch {
    // REASON: Hostile getters on a notice object must not throw during tap dismissal.
    return current;
  }
}

/** The mood a mood chip carries (`text_key` = `mood:<name>`). */
export function moodFromChip(chip: unknown): string | null {
  const parsed = readWireChip(chip);
  if (!parsed || parsed.kind !== 'mood') return null;
  const cleanedKey = cleanDisplayText(parsed.text_key);
  if (!cleanedKey.startsWith('mood:')) return null;
  const mood = cleanDisplayText(cleanedKey.slice(5));
  return mood || null;
}

function reduceChipNotice(current: VigilNotice | null, event: object): VigilNotice | null {
  const next = noticeFromChip(ownProp(event, 'chip'));
  if (!next) return current;
  return ownProp(current, 'kind') === 'alarm' && next.kind !== 'alarm' ? current : next;
}

function reduceChipClearedNotice(current: VigilNotice | null, event: object): VigilNotice | null {
  const id = ownProp(ownProp(event, 'cleared'), 'id');
  if (!isSafeChipId(id)) return current;
  return current != null && Object.is(ownProp(current, 'id'), id) ? null : current;
}

function readChipAt(rawChips: readonly unknown[], index: number): WireChip | null {
  if (!Object.hasOwn(rawChips, index)) return null;
  try {
    const parsed = readWireChip(rawChips[index]);
    return parsed && parsed.kind !== 'mood' ? parsed : null;
  } catch {
    // REASON: Poisoned array index getters inside state.chips are skipped cleanly.
    return null;
  }
}

function reduceStateSnapshotNotice(event: object): VigilNotice | null {
  const rawChips = ownProp(ownProp(event, 'state'), 'chips');
  if (!Array.isArray(rawChips)) return null;
  const chips: WireChip[] = [];
  for (let i = 0; i < rawChips.length; i += 1) {
    const parsed = readChipAt(rawChips, i);
    if (parsed) chips.push(parsed);
  }
  chips.sort((a, b) => (b.seq === a.seq ? 0 : b.seq - a.seq));
  const pick = chips.find((c) => c.kind === 'alarm') ?? chips[0];
  return pick ? noticeFromChip(pick) : null;
}

/** The notice after one gateway event. A live alarm holds against radio chips;
 * a clear takes down only the chip it names; the reconnect snapshot redraws
 * from its live chips (a live alarm first, else the newest). */
export function reduceVigilNotice(current: VigilNotice | null, event: unknown): VigilNotice | null {
  if (!isPlainObject(event)) return current;
  const type = ownProp(event, 'type');
  if (type === 'chip') return reduceChipNotice(current, event);
  if (type === 'chip_cleared') return reduceChipClearedNotice(current, event);
  if (type === 'state') return reduceStateSnapshotNotice(event);
  return current;
}

// The gateway's refusals arrive as `code: message`. A catalogued
// refusal's message is a sentence written for the operator, so Vigil shows the
// sentence alone; a terse refusal keeps its code (Glyph's gatewayErrorDisplayText).
const CATALOG_REFUSAL = /^[a-z][a-z0-9_]*: ([A-Z][\s\S]*[.?])$/;

export function vigilErrorText(message: unknown): string {
  if (typeof message !== 'string') return '';
  const cleaned = cleanDisplayText(message);
  if (!cleaned) return '';
  const match = CATALOG_REFUSAL.exec(cleaned);
  return match ? match[1] : cleaned;
}

// A refusal that arrives before a session is confirmed is the
// bind itself failing (or `session_required`: audio with no session), so the
// mic stops rather than streaming into refusals. The workspace stays unset by
// default — the browser cannot know the gateway host's paths, so none is sent and
// the gateway's `[frontend] default_workspace` applies — so a
// workspace refusal with no override names the setting that fixes it.
const REFUSAL_CODE = /^([a-z][a-z0-9_]*):/;

export type VigilRefusal = { stopMicrophone: boolean; text: string };

export function vigilRefusal(message: unknown, context: unknown): VigilRefusal {
  const safeMessage = typeof message === 'string' ? cleanDisplayText(message) : '';
  const rawWorkspace = ownProp(context, 'workspaceOverride');
  const workspaceOverride = typeof rawWorkspace === 'string' ? rawWorkspace : '';
  const sessionConfirmed = ownProp(context, 'sessionConfirmed') === true;
  const code = REFUSAL_CODE.exec(safeMessage)?.[1] ?? '';
  let text = vigilErrorText(safeMessage);
  if (code === 'loadout_resolution_failed' && !workspaceOverride.trim()) {
    text += ' Set VITE_VULPINE_GATEWAY_WORKSPACE to the absolute path of the agent workspace on the gateway host.';
  }
  return { stopMicrophone: !sessionConfirmed || code === 'session_required', text };
}

// A connection failure is not a refusal. The Client Core types it (`reason` on its
// error: nothing answered the dial, or the socket was taken and no hello came); the status line is then the link's own
// ("No gateway answered at <url>; trying again in N s", linkFailureLine in @voidfab/vulpine-voice-client, counting down), and
// the mic line says why the mic stopped without the refusal words, which stay for typed refusals (vigilRefusal above).
export function vigilLinkMicLine(reason: unknown): string {
  if (reason === 'unreachable') return 'Mic stopped: no gateway answered';
  if (reason === 'no_hello') return 'Mic stopped: the gateway never said hello';
  return 'Mic stopped: gateway link lost';
}

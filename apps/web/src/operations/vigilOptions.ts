/**
 * The state behind Vigil's options drawer — what Operations → Look, Session and
 * Diagnostics show and change, and what the page draws from it: the support portrait's rig (the faces, or the fox
 * from a clip folder, with its roam wait), the ASCII pass and its knobs, the camera in the You position, and the rig
 * report's last line. Before these were module constants read once from the URL or the build (main.tsx's
 * PORTRAIT_SETTING and SUPPORT_EFFECT); now each is state, remembered in this browser and mirrored by the URL
 * (src/settings.ts).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CANVAS_FOX_RIG, MATRIX_FACE_RIG, rigReportWire, type VigilRig, type VigilRigReport } from '../portrait/rig';
import { rigReportControl, rigReportKey, type RigReport } from '@voidfab/vulpine-voice-client/presentation';
import { loadVigilClipRig, withRoamAfter } from '../portrait/clipRigLoad';
import { fetchWithSignal } from '../portrait/fetchWithSignal';
import { rigClipNames } from '../portrait/avatarRequest';
import { useCamera } from '../effects/useCamera';
import { useLive2DRig } from '../live2d/useLive2DRig';
import type { PortraitKind } from '../portrait/portraitSetting';
import type { FrameStats } from '../effects/frameStats';
import type { PortraitEffect, PortraitReading } from '../frame/types';
import type { VigilSession } from '../session/useVigilSession';
import { browserStorage, persistVigilSetting, portraitSettingOf, readVigilSettings, type ObserveChoice, type VigilSettingName, type VigilSettings } from '../settings';
import { observeSwitchOf, persistClipRoute, storedClipRoute } from '../settings';

/** The roam now button's idle wait (the showcase's ROAM_NOW_MS): the fox walks a second after it stands idle. */
const ROAM_NOW_MS = 1_000;

/** The clip rig a folder names, once it answers; the load's note is the Support portrait section's status line. */
function useFolderRig(folder: string | null, notify: (note: string) => void, revision: number) {
  const [loaded, setLoaded] = useState<{ folder: string; revision: number; rig: Extract<VigilRig, { kind: 'clip' }> | null; note: string } | null>(null);
  // the note goes to whoever asked last; a new callback never reloads the folder
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  useEffect(() => {
    if (!folder) return;
    let live = true;
    const controller = new AbortController();
    void loadVigilClipRig(folder, fetchWithSignal(controller.signal)).then(
      ({ rig, note }) => {
        if (!live) return;
        setLoaded({ folder, revision, rig, note });
        notifyRef.current(note);
      },
      (error: unknown) => {
        if (!live) return;
        const note = `clip rig load failed: ${error instanceof Error ? error.message : String(error)}`;
        setLoaded({ folder, revision, rig: null, note });
        notifyRef.current(note);
      },
    );
    return () => { live = false; controller.abort(); };
  }, [folder, revision]);
  // a load for another folder (or none) never draws: switching to the faces drops the fox at once
  return loaded && loaded.folder === folder && loaded.revision === revision ? loaded : null;
}

/** The caption's word for the support rig (the faces have none). */
const RIG_WORDS: Record<PortraitKind, string | null> = { portrait: null, clip: 'fox', live2d: 'live2d', canvas: 'canvas fox', matrix: 'matrix face' };

/** Procedural zero-asset rig for canvas or matrix settings; undefined for portrait, clip, live2d, or refused. */
function proceduralRigFor(portrait: ReturnType<typeof portraitSettingOf>): VigilRig | undefined {
  if (portrait === 'refused') return undefined;
  if (portrait.kind === 'canvas') return CANVAS_FOX_RIG;
  return portrait.kind === 'matrix' ? MATRIX_FACE_RIG : undefined;
}

/** The caption word for a mounted support rig. */
function rigWordFor(rig: VigilRig | undefined): string | null {
  if (!rig || rig.kind === 'atlas') return null;
  return RIG_WORDS[rig.kind];
}

/** The folder (clip) or model (live2d) a portrait setting loads, or null when it is another kind or refused. */
function portraitTarget(portrait: ReturnType<typeof portraitSettingOf>, kind: 'clip' | 'live2d'): string | null {
  if (portrait === 'refused' || portrait.kind !== kind) return null;
  return portrait.kind === 'clip' ? portrait.folder : portrait.kind === 'live2d' ? portrait.model : null;
}

/** The Support portrait section's status line. */
function portraitStatusLine(kind: PortraitKind, refused: boolean, live2dStatus: string, clipNote: string | null): string {
  if (kind === 'portrait') return 'the persona faces draw';
  if (kind === 'canvas') return 'procedural canvas fox draws';
  if (kind === 'matrix') return 'dot-matrix FACS face draws';
  if (refused) return `${kind === 'live2d' ? 'model' : 'folder'} refused: an http(s) URL or a path on this page's server (the faces draw)`;
  if (kind === 'live2d') return live2dStatus;
  return clipNote ?? 'loading the clip folder…';
}

/** What the camera row shows: the state, in the words a person reads. */
const CAMERA_WORDS: Record<string, string> = {
  // Denied says where: the browser's site setting, and on a Mac the browser's row under Privacy & Security
  off: 'off', starting: 'starting…', live: 'live', denied: 'denied (allow the camera for this page in the browser\'s site settings; on a Mac also System Settings → Privacy & Security → Camera for the browser)',
  'no-device': 'no camera found', unsupported: 'unsupported here (a phone needs https)', error: 'failed to start',
  // Automatic never opens a Continuity iPhone; choosing it in the device menu does
  'phone-only': 'only an iPhone camera here: choose it under Camera device to use it',
};

export function useVigilOptions(vigil: Pick<VigilSession, 'reportRig' | 'applyObserveSwitch' | 'onAvatarAction' | 'setMotionPlan' | 'applyRoom'>, notify: (note: string) => void, portraitRequested = true, portraitRevision = 0) {
  const [settings, setSettings] = useState<VigilSettings>(() => readVigilSettings({
    env: import.meta.env, search: window.location.search, origin: window.location.origin, storage: browserStorage(),
  }));
  const update = useCallback(<K extends VigilSettingName>(name: K, value: VigilSettings[K]) => {
    setSettings((previous) => {
      const next = { ...previous, [name]: value };
      persistVigilSetting(name, next, { storage: browserStorage(), location: window.location, history: window.history });
      return next;
    });
  }, []);

  // Look → Support portrait: the faces, the fox from the folder, or a Live2D model from the dev
  // server's /live2d or a typed path (refused: not http(s) or a path on this origin)
  const portrait = portraitSettingOf(settings.portrait, window.location.origin);
  const loaded = useFolderRig(portraitRequested ? portraitTarget(portrait, 'clip') : null, notify, portraitRevision);
  const live2d = useLive2DRig(portraitRequested ? portraitTarget(portrait, 'live2d') : null, vigil.onAvatarAction, notify, settings.avatarHood, portraitRevision);
  const [roamNow, setRoamNow] = useState(false);
  const clipRig = useMemo(() => (loaded?.rig ? withRoamAfter(loaded.rig, roamNow ? ROAM_NOW_MS : settings.roamAfterMs) : undefined),
    [loaded, roamNow, settings.roamAfterMs]);
  const supportRig = live2d.rig ?? clipRig ?? proceduralRigFor(portrait);
  const portraitStatus = portraitStatusLine(settings.portrait.kind, portrait === 'refused', live2d.status, loaded?.note ?? null);

  // Look → Effect: the ASCII pass and its knobs; its meter is the Diagnostics tab's Effect row
  const [effectStats, setEffectStats] = useState<FrameStats | null>(null);
  const { kind: effectKind, cell, tint, scanlines } = settings.effect;
  // Look → Effect → Decode at the cell's scale: how the fox's frames are decoded for the pass
  const { composeAtScale } = settings.decode;
  const supportEffect = useMemo<PortraitEffect | null>(() => (effectKind === 'ascii'
    ? { kind: 'ascii', uniforms: { cell, tint, scanlines }, onStats: setEffectStats, composeAtScale } : null), [effectKind, cell, tint, scanlines, composeAtScale]);

  // Look → Camera: the operator's portrait shows the camera (a click each page load; never remembered)
  const camera = useCamera((event, data) => console.info(`[vigil] ${event}`, data));
  const operatorFeed: Pick<PortraitReading, 'feed' | 'effect'> = camera.stream
    ? { feed: { stream: camera.stream }, ...(supportEffect ? { effect: supportEffect } : {}) } : {};

  // Diagnostics → Rig: the last report, as the Admin would print it
  const [lastRig, setLastRig] = useState<RigReport | null>(null);
  const { reportRig: sendRig } = vigil;
  const reportRig = useCallback((report: VigilRigReport) => {
    const wire = rigReportWire(report);
    sendRig(wire);
    // The row changes only when the report the wire carries does (the wire's own dedupe key)
    setLastRig((previous) => (previous && rigReportKey(rigReportControl(previous)) === rigReportKey(rigReportControl(wire)) ? previous : wire));
  }, [sendRig]);

  // Session → Observe: an observer binds with another hello (text only, role ui). Applying it no
  // longer reloads: the choice is remembered and mirrored, and the session rebuilds its Client Core in place
  const { applyObserveSwitch } = vigil;
  const applyObserve = useCallback((choice: ObserveChoice) => {
    const observe = { on: choice.on, sessionId: choice.sessionId.trim() };
    update('observe', observe);
    applyObserveSwitch(observeSwitchOf(observe));
  }, [update, applyObserveSwitch]);

  // Look → Avatar follows replies and Session → Room, remembered and mirrored like the rest; each
  // also reaches the session (the switch at once, the room by binding again)
  const { setMotionPlan: sendMotionPlan, applyRoom: sendRoom } = vigil;
  const setMotionPlan = useCallback((on: boolean) => {
    update('motionPlan', on);
    sendMotionPlan(on);
  }, [update, sendMotionPlan]);
  const applyRoom = useCallback((room: string) => {
    update('room', room);
    sendRoom(room);
  }, [update, sendRoom]);

  // Look's clip buttons through the gateway (off: they act on this page only), remembered here
  const [clipRoute, setClipRouteState] = useState(() => storedClipRoute(browserStorage()));
  const setClipRoute = useCallback((gateway: boolean) => {
    setClipRouteState(gateway);
    persistClipRoute(browserStorage(), gateway);
  }, []);

  const caption = [rigWordFor(supportRig), effectKind === 'ascii' ? 'ascii' : null, camera.stream ? 'camera' : null].filter(Boolean).join(' · ');
  return {
    settings,
    update,
    portraitStatus,
    supportRig,
    rigNames: supportRig?.kind === 'clip' ? rigClipNames(supportRig.manifest.clips) : [],
    live2d: { emotes: live2d.emotes, wear: live2d.wear, worn: live2d.worn },
    roamNow,
    setRoamNow,
    supportEffect,
    effectStats,
    camera: {
      state: camera.state, word: Object.hasOwn(CAMERA_WORDS, camera.state) ? CAMERA_WORDS[camera.state] : camera.state, start: camera.start, stop: camera.stop,
      // Look → Camera → Camera device, the mic's pick for the camera
      choice: camera.choice, cameras: camera.cameras, choose: camera.choose, refresh: camera.refresh,
    },
    operatorFeed,
    lastRig,
    reportRig,
    caption,
    applyObserve,
    clipRoute,
    setClipRoute,
    setMotionPlan,
    applyRoom,
  };
}

export type VigilOptions = ReturnType<typeof useVigilOptions>;

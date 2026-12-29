/**
 * The `live2d` portrait's state in Operations: the model the setting names (its files read, no
 * textures yet: the portrait loads those), the expression driver the portrait wears (a hub fed by the gateway's
 * routed `set_expression` and by the Look tab's buttons), and the status line.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createExpressionHub, pickFromAvatarAction } from './expressionPick';
import { loadLive2DPlan, NO_LIVE2D_MODEL, sanitizeLive2DUrl, type Live2DLoad } from './modelFiles';
import type { Live2DRig } from './Live2DPortrait';
import { sanitizeAssetUrlParam } from '../portrait/clipRigLoad';
import { fetchWithSignal } from '../portrait/fetchWithSignal';
import type { AvatarActionPayload } from '../portrait/avatarRequest';

type AvatarActions = (listener: (action: AvatarActionPayload) => void) => () => void;

export function useLive2DRig(model: string | null, onAvatarAction: AvatarActions, notify: (note: string) => void, hood = true, revision = 0) {
  const hub = useMemo(() => createExpressionHub(), []);
  const [loaded, setLoaded] = useState<{ model: string; revision: number; load: Live2DLoad } | null>(null);
  const [worn, setWorn] = useState<string | null>(null);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  useEffect(() => {
    if (!model) return;
    const origin = typeof window === 'object' && window.location ? window.location.origin : '';
    const paramChecked = sanitizeAssetUrlParam(model, origin);
    const safeModel = paramChecked ? sanitizeLive2DUrl(paramChecked, origin) : null;
    if (!safeModel) {
      const load: Live2DLoad = { plan: null, note: NO_LIVE2D_MODEL };
      setLoaded({ model, revision, load });
      notifyRef.current(load.note);
      return;
    }
    let live = true;
    const controller = new AbortController();
    void loadLive2DPlan(safeModel, origin, fetchWithSignal(controller.signal)).then(
      (load) => {
        if (!live) return;
        setLoaded({ model, revision, load });
        notifyRef.current(load.plan ? `Live2D ${load.plan.name}: ${load.plan.emotes.length} emotes` : load.note);
      },
      (error: unknown) => {
        if (!live) return;
        const note = `Live2D load failed: ${error instanceof Error ? error.message : String(error)}`;
        setLoaded({ model, revision, load: { plan: null, note } });
        notifyRef.current(note);
      },
    );
    return () => { live = false; controller.abort(); };
  }, [model, revision]);
  const load = loaded && loaded.model === model && loaded.revision === revision ? loaded.load : null;
  const emotes = useMemo(() => load?.plan?.emotes ?? [], [load]);
  // the gateway's routed set_expression (the decision model's motion_plan pick or the operator's command) and clear
  useEffect(() => {
    if (!emotes.length) return;
    return onAvatarAction((action) => {
      const pick = pickFromAvatarAction(action, emotes);
      if (pick) hub.push(pick);
    });
  }, [emotes, onAvatarAction, hub]);
  useEffect(() => hub.subscribe((pick) => setWorn(pick.expression)), [hub]);
  const rig = useMemo<Live2DRig | undefined>(() => {
    if (!model) return undefined;
    if (!load) return { kind: 'live2d', plan: null, note: 'loading the Live2D model…', picks: hub };
    // The hood rides on the rig; the loaded model is kept when it turns
    return load.plan ? { kind: 'live2d', plan: load.plan, model3: load.model3, picks: hub, hood } : { kind: 'live2d', plan: null, note: load.note, picks: hub };
  }, [model, load, hub, hood]);
  /** Operations → Look: wear one emote now (or rest), held until the next pick. */
  const wear = useCallback((expression: string | null) => hub.push({ expression, intensity: 1, holdMs: 0, source: 'requested_emotion' }), [hub]);
  const status = !model ? '' : !load ? 'loading the Live2D model…'
    : load.plan ? `Live2D ${load.plan.name} from ${load.plan.folderUrl}: ${emotes.length} emotes, idle ${load.plan.idleMotion ? 'on' : 'none'}, physics ${load.plan.physics ? 'on' : 'none'}` : load.note;
  return { rig, emotes, wear, worn, status };
}

/**
 * The showcase's Live2D rig (`/showcase.html?live2d=/live2d`): a vtuber model on the scripted call,
 * no gateway and no audio. Its mouth follows the call's scripted speaking level, and a scripted driver stands in for
 * the decision model: each time the call starts speaking it picks the model's next emote, in the model's own order.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createExpressionHub, type ExpressionPick } from './expressionPick';
import { loadLive2DPlan, type Live2DLoad } from './modelFiles';
import { fetchWithSignal } from '../portrait/fetchWithSignal';
import { live2dModelParam } from '../portrait/portraitSetting';
import type { Live2DRig } from './Live2DPortrait';

/** The scripted stand-in's pick for the n-th spoken reply: the emotes in turn (rest when the model has none). Pure. */
export function scriptedPick(emotes: readonly string[], n: number): ExpressionPick {
  const idx = emotes.length && Number.isFinite(n) ? ((Math.trunc(n) % emotes.length) + emotes.length) % emotes.length : 0;
  const expression = emotes.length ? emotes[idx]! : null;
  return { expression, intensity: 1, holdMs: 0, source: 'scripted' };
}

export function useShowcaseLive2D(search: string, origin: string, phase: string): { rig: Live2DRig | null; note: string } {
  const model = useMemo(() => live2dModelParam(search, origin), [search, origin]);
  const hub = useMemo(() => createExpressionHub(), []);
  const [load, setLoad] = useState<Live2DLoad | null>(null);
  const replies = useRef(0);
  useEffect(() => {
    if (!model) return;
    let live = true;
    const controller = new AbortController();
    void loadLive2DPlan(model, origin, fetchWithSignal(controller.signal)).then(
      (loaded) => { if (live) setLoad(loaded); },
      (error: unknown) => {
        if (live) setLoad({ plan: null, note: `Live2D load failed: ${error instanceof Error ? error.message : String(error)}` });
      },
    );
    return () => {
      live = false;
      controller.abort();
    };
  }, [model, origin]);
  const emotes = load?.plan?.emotes;
  useEffect(() => {
    if (phase !== 'speaking' || !emotes) return;
    hub.push(scriptedPick(emotes, replies.current));
    replies.current += 1;
  }, [phase, emotes, hub]);
  const rig = useMemo<Live2DRig | null>(() => {
    if (!model) return null;
    if (!load) return { kind: 'live2d', plan: null, note: 'loading the Live2D model…', picks: hub };
    return load.plan ? { kind: 'live2d', plan: load.plan, model3: load.model3, picks: hub } : { kind: 'live2d', plan: null, note: load.note, picks: hub };
  }, [model, load, hub]);
  const note = load?.plan ? `Live2D ${load.plan.name}: ${load.plan.emotes.length} emotes, a scripted pick per reply` : load?.note ?? '';
  return { rig, note };
}

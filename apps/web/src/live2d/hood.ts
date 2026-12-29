/**
 * The hood a Live2D model wears. A model with a hood carries a toggle parameter for it. Look → Support
 * portrait → Hood (on unless switched off, `vigil.avatarHood.v1`, `?hood=0`) aims it every frame, before the worn
 * expression, so a toggle expression still acts on top.
 *
 * The parameter is found by its id (one that names
 * `hood`, any case), its range's top is on and its bottom off, and an id that also names `off` reads the other way
 * round. Nothing names a model; one with no such parameter is left alone. Pure.
 */

import { parseBooleanQueryParam } from '../queryParams';

/** A parameter's range, as the model holds it; null when the model has no such parameter. */
export type ParamRange = (id: string) => readonly [number, number] | null;

export type HoodTarget = { id: string; value: number };

/** The parameter that puts the model's hood on (`on`) or off and the value for it, or null: the model has none. */
export function hoodTarget(ids: readonly string[], range: ParamRange, on: boolean): HoodTarget | null {
  const id = ids.find((name) => name.toLowerCase().includes('hood'));
  if (!id) return null;
  const bounds = range(id);
  if (!bounds || !Number.isFinite(bounds[0]) || !Number.isFinite(bounds[1])) return null;
  const [low, high] = [Math.min(bounds[0], bounds[1]), Math.max(bounds[0], bounds[1])];
  const up = on !== id.toLowerCase().includes('off');
  return { id, value: up ? high : low };
}

/** `?hood=0|1` (also off/on, false/true), or null when the URL does not say. */
export function hoodParam(search: string): boolean | null {
  return parseBooleanQueryParam(search, 'hood');
}

/**
 * Where the Live2D portrait's renderer goes. This repository ships none: the renderer Vigil was written against
 * (pixi-live2d-display) carries Live2D's Cubism Framework, which is under Live2D's own license. To draw a model, return
 * a `Live2DStage` from `createLive2DStage`; the portrait, its expressions and its mouth are ready for one.
 */
import type { Live2DJson, Live2DPlan } from './modelFiles';
import type { PuppetModel } from './puppet';

export type Live2DStage = {
  /** The model's parameters, for the puppet. */
  model: PuppetModel;
  /** Called after the renderer's motion, blink, breath and physics, before the meshes update (puppet.apply). */
  onBeforeModelUpdate(callback: () => void): void;
  /** Whether the model has motion of its own to play (an idle motion, physics, blinks). */
  animates(): boolean;
  /** Advance the model by `dtMs` and draw it. */
  frame(dtMs: number): void;
  resize(width: number, height: number, dpr: number): void;
  /** Reduced motion: no idle motion, blinks, breath or physics; the face holds still between picks. */
  setStill(still: boolean): void;
  /** The loaded size: textures uploaded and their total bytes on the GPU. */
  textures: { count: number; bytes: number; side: number };
  destroy(): void;
};

/** Load the plan's model onto `canvas`. Always refuses here: see the note above. */
export async function createLive2DStage(_canvas: HTMLCanvasElement, _plan: Live2DPlan, _model3: Live2DJson): Promise<Live2DStage> {
  throw new Error('this build has no Live2D renderer');
}

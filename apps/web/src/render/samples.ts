// One sample frame per render kind (plus an unknown kind for the
// fallback card), for the showcase's "panel" button and the registry test.
// Invented counts; nothing here is household data.
//
// The frames live in samples.json, which the gateway's command line reads too, so you
// preview a kind on a live panel with the same body the showcase draws.
import type { RenderFrame } from '@voidfab/vulpine-voice-client/presentation';
import samples from './samples.json';

function isRenderFrameList(value: unknown): value is readonly RenderFrame[] {
  return Array.isArray(value) && value.every(
    (entry) => typeof entry === 'object' && entry !== null && 'renderId' in entry && 'kind' in entry && 'status' in entry && 'data' in entry,
  );
}

export const SAMPLE_RENDERS: readonly RenderFrame[] = isRenderFrameList(samples) ? samples : [];

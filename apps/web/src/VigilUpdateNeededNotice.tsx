import type { UpdateNeeded, UpdateRoute } from '@voidfab/vulpine-voice-client';
import { cleanDisplayText } from './displaySanitize';

export const UPDATE_NEEDED_TITLE = 'Update needed';

export type UpdateNeededNoticeWords = {
  lead: string;
  guidance: string;
};

function productLabel(product: string): string {
  const trimmed = cleanDisplayText(product);
  if (trimmed === 'vigil') return 'Vigil';
  if (trimmed === 'glyph') return 'Glyph';
  if (trimmed === 'gateway') return 'Vulpine Gateway';
  return trimmed || 'Vulpine';
}

const ROUTE_GUIDANCE: Record<UpdateRoute, (update: { side: string; floor: string }, label: string) => string> = {
  sparkle: () => 'Use Check for Updates to install the newer build, then try again.',
  testflight: (_update, label) => `Update ${label} from TestFlight, then try again.`,
  gateway_app: () => 'Update Vulpine Gateway on the gateway host, then try again.',
  other: (update, label) =>
    update.side === 'gateway'
      ? `Update ${label} to ${update.floor} or newer, then try again.`
      : `Reload or update ${label} to ${update.floor} or newer, then try again.`,
};

function guidanceForRoute(route: string): (update: { side: string; floor: string }, label: string) => string {
  if (route === 'sparkle' || route === 'testflight' || route === 'gateway_app' || route === 'other') return ROUTE_GUIDANCE[route];
  return ROUTE_GUIDANCE.other;
}

export function updateNeededWords(update: UpdateNeeded): UpdateNeededNoticeWords {
  const side = cleanDisplayText(update.side);
  const label = productLabel(update.product);
  const version = cleanDisplayText(update.version) || 'an older build';
  const floor = cleanDisplayText(update.floor) || 'the required version';
  const lead =
    side === 'gateway'
      ? `Your ${label} runs ${version}; this Vigil needs ${floor} or newer.`
      : `This ${label} runs ${version}; the gateway needs ${floor} or newer.`;
  const route = cleanDisplayText(update.update_via);
  return { lead, guidance: guidanceForRoute(route)({ side, floor }, label) };
}

export function VigilUpdateNeededNotice({
  update,
  onRetry,
}: {
  update: UpdateNeeded | null;
  onRetry: () => void;
}) {
  if (!update) return null;
  const words = updateNeededWords(update);
  return (
    <section
      className="vigilUpdateNeeded"
      data-chrome="update-needed"
      data-update-side={cleanDisplayText(update.side)}
      data-update-product={cleanDisplayText(update.product)}
      data-update-via={cleanDisplayText(update.update_via)}
      role="status"
      aria-live="polite"
      aria-label={UPDATE_NEEDED_TITLE}
    >
      <p className="vigilUpdateNeededTitle">{UPDATE_NEEDED_TITLE}</p>
      <p className="vigilUpdateNeededLead">{words.lead}</p>
      <p className="vigilUpdateNeededHow">{words.guidance}</p>
      <button type="button" className="vigilUpdateNeededRetry" data-update-needed-retry onClick={onRetry}>
        Try again
      </button>
    </section>
  );
}

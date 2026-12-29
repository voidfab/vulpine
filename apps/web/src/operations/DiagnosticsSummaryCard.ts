import { Schema } from 'effect';
import { UiSchema } from 'effect/ui';
import { Html } from 'effect/ui/html';
import { cleanDisplayText } from '../displaySanitize';
import { Badge, Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../ui';

const SummaryMessage = UiSchema.TaggedEnum({
  PressedCopy: {},
});

const SummaryEvents = UiSchema.TaggedEnum({
  RequestedCopySummary: {},
});

const DiagnosticsSummaryProps = Schema.Struct({
  connected: Schema.Boolean,
  linkRow: Schema.String,
  phase: Schema.String,
  eventCount: Schema.Number,
});

export const DiagnosticsSummaryCard = Html.component({
  name: 'DiagnosticsSummaryCard',
  props: DiagnosticsSummaryProps,
  model: Schema.Struct({}),
  message: SummaryMessage,
  events: SummaryEvents,
}).make({
  init: () => ({}),
  update: ($) => $.emit(SummaryEvents.RequestedCopySummary()),
  view: (h) => {
    const { connected, linkRow, phase, eventCount } = h.props;
    const safeLinkRow = cleanDisplayText(linkRow) || (connected ? 'linked' : 'offline');
    const safePhase = cleanDisplayText(phase) || 'unknown';
    const safeCount = Number.isFinite(eventCount) && eventCount >= 0 ? Math.floor(eventCount) : 0;
    const countLabel = safeCount === 1 ? '1 diagnostic event' : `${safeCount} diagnostic events`;
    return Card(h).children(
      CardHeader(h).children(
        CardTitle(h).children('Connection summary'),
        Badge(h, { props: { variant: connected ? 'default' : 'outline' } }).children(
          connected ? 'Linked' : 'Offline',
        ),
        CardDescription(h).children(`Link: ${safeLinkRow}`),
      ),
      CardContent(h).children(
        h.span.class('vui-diag-meta').children(`phase: ${safePhase} · ${countLabel}`),
      ),
      CardFooter(h).children(
        Button(h, {
          props: { variant: 'secondary', size: 'sm' },
          onPress: SummaryMessage.PressedCopy(),
        })
          .attr('data-testid', 'effect-ui-copy-summary')
          .children('Copy summary'),
      ),
    );
  },
});

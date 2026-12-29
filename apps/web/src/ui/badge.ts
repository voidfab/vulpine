/**
 * Vigil's badge.
 * Built on `effect/ui/html` and styled with Vigil CSS tokens.
 */
import type * as Html from 'effect/ui/html/Html';

type BadgeVariant = 'default' | 'secondary' | 'outline' | 'destructive';

const BADGE_VARIANTS: ReadonlySet<string> = new Set<BadgeVariant>([
  'default',
  'secondary',
  'outline',
  'destructive',
]);

interface BadgeProps {
  readonly variant?: BadgeVariant | undefined;
}

type BadgeElement<Msg, R = never> = Html.Element<
  Msg,
  R,
  Html.EventsOf<'span'>,
  HTMLSpanElement,
  'span'
>;

interface BadgeOptions<Msg, R = never> {
  readonly element?: BadgeElement<Msg, R> | undefined;
  readonly props?: BadgeProps | undefined;
}

export function Badge<Msg, R = never>(
  h: { readonly span: Html.Element<Msg, never, Html.EventsOf<'span'>, HTMLSpanElement, 'span'> },
  options: BadgeOptions<Msg, R> = {},
): BadgeElement<Msg, R> {
  const rawVariant = options.props?.variant;
  const variant: BadgeVariant = rawVariant && BADGE_VARIANTS.has(rawVariant) ? rawVariant : 'default';
  const base: BadgeElement<Msg, R> = options.element ?? h.span;
  return base
    .class('vui-badge', `vui-badge--${variant}`)
    .attrs({
      'data-slot': 'badge',
      'data-variant': variant,
    });
}

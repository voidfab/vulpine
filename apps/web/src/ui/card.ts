/**
 * Vigil's card parts.
 * Built on `effect/ui/html` and styled with Vigil CSS tokens.
 */
import type * as Html from 'effect/ui/html/Html';

export function Card<Msg>(h: Html.H<Msg>) {
  return h.div.class('vui-card').attr('data-slot', 'card');
}

export function CardHeader<Msg>(h: Html.H<Msg>) {
  return h.div.class('vui-card-header').attr('data-slot', 'card-header');
}

export function CardTitle<Msg>(h: Html.H<Msg>) {
  return h.h4.class('vui-card-title').attr('data-slot', 'card-title');
}

export function CardDescription<Msg>(h: Html.H<Msg>) {
  return h.p.class('vui-card-description').attr('data-slot', 'card-description');
}

export function CardContent<Msg>(h: Html.H<Msg>) {
  return h.div.class('vui-card-content').attr('data-slot', 'card-content');
}

export function CardFooter<Msg>(h: Html.H<Msg>) {
  return h.div.class('vui-card-footer').attr('data-slot', 'card-footer');
}

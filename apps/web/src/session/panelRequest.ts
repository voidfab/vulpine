// The gateway's `panel_control {panel, op}` is
// the brain asking this page to move its conversation panel (Vigil's transcript drawer). Pure: a request carries a
// sequence number so asking "hide" twice still re-runs the effect that applies it.
import { panelControlEvent, type PanelControlOp } from '@voidfab/vulpine-voice-client';

export type PanelRequest = { readonly seq: number; readonly op: PanelControlOp };

/** The pending request after `event`; any other event leaves it. */
export function reducePanelRequest(current: PanelRequest | null, event: unknown): PanelRequest | null {
  const word = panelControlEvent(event);
  return word ? { seq: (current?.seq ?? 0) + 1, op: word.op } : current;
}

/** Whether the transcript drawer is open once `op` is applied: show opens it; hide and close put it away (Vigil has
 * no state between hidden and closed). */
export function transcriptOpenAfter(op: PanelControlOp): boolean {
  return op === 'show';
}

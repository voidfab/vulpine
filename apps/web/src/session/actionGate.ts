// What a press answers when it cannot reach the gateway or the
// microphone. CALL, END, TEST CALL, INTERRUPT, NEW SESSION, PUSH TO TALK and SEND SPEECH each either do what they say
// or say why not in one line, which the page shows as its toast. Push to talk and send
// speech are also disabled in Operations while `talkBlocked` names a reason, and that reason stays beside them.

/** The line every press answers with while the gateway link is down. */
export const NO_LINK = 'No link: connect first.';

/** SEND SPEECH (or a released hold) with no capture open: nothing was recorded, so nothing is finalizing. */
export const NOTHING_TO_SEND = 'Nothing to send: the microphone is not open.';

/** NEW SESSION with no link still dials again (the only manual redial while a handshake stalls), and says so. */
export const REDIAL = 'No link: dialing the gateway again; the new session starts when it answers.';

/** The microphone faults that hold push to talk until something changes (`micFault`). */
// A blocked microphone is tried again from Operations › Voice, not by a reload (Safari fires no
// permission change, so nothing lifts the block on its own there).
export const MIC_BLOCKED = 'Microphone blocked: allow it for this page, then try the microphone again.';
export const MIC_MISSING = 'No microphone found: connect one or pick another input.';
export const MIC_GONE = 'The chosen input is gone: pick another input.';
export const NO_MIC_API = 'No microphone on this page: open it over https or on localhost.';

/** One answer the session gives a press; `seq` makes a repeated line a new answer. */
export type ActionNotice = { text: string; seq: number };

/** The line a press answers with when there is no link: the rule, then what was not sent. */
export function noLinkLine(what: string): string {
  const trimmed = what.trim();
  const label = trimmed ? `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}` : 'Action';
  return `${NO_LINK} ${label} not sent.`;
}

/** Why push to talk cannot record now, '' when it can: the link first, then the microphone's own fault. */
export function talkBlocked(connected: boolean, micFault: string): string {
  return connected ? micFault : NO_LINK;
}

/**
 * The fault a failed microphone start leaves, by the browser's error name. A denial, a missing device or a chosen
 * input that is gone holds push to talk until something changes; any other failure (a busy device, a channel the
 * input did not prove) leaves push to talk free to try again, its words in the status line.
 */
export function micFaultFrom(errorName: string | undefined): string {
  if (errorName === 'NotAllowedError' || errorName === 'SecurityError') return MIC_BLOCKED;
  if (errorName === 'NotFoundError') return MIC_MISSING;
  if (errorName === 'OverconstrainedError') return MIC_GONE;
  return '';
}

/** The fault after the browser reports the microphone permission: denied blocks; granted or prompt lifts a block. */
export function micFaultOnPermission(state: string, fault: string): string {
  if (state === 'denied') return MIC_BLOCKED;
  if (state === 'granted' || state === 'prompt') return fault === MIC_BLOCKED ? '' : fault;
  return fault;
}

/** The fault after an input appears or goes: a missing or gone device may be back, so push to talk may try again. */
export function micFaultOnDeviceChange(fault: string): string {
  return fault === MIC_MISSING || fault === MIC_GONE ? '' : fault;
}

/** A page with no getUserMedia (plain http on a LAN address) can never open the microphone. */
export function microphoneApiFault(devices: { getUserMedia?: unknown } | undefined): string {
  return typeof devices?.getUserMedia === 'function' ? '' : NO_MIC_API;
}

/** The Voice tab's button beside the blocked reason. */
export const MIC_RETRY = 'try the microphone again';

/** A retry that opened the microphone and closed it again (no link, or auto mic off): push to talk may record. */
export const MIC_READY = 'Microphone allowed: push to talk can record.';

/** Whether "try the microphone again" can help: a start's fault, never the page's (no getUserMedia here). */
export function micRetryable(micFault: string): boolean {
  return micFault !== '' && micFault !== NO_MIC_API;
}

// Operations → Look's clip buttons with "send through the gateway" on. A press goes out
// as the Client Core's `sendAvatarAction` to this page's own session, so that session's router judges it and its Admin
// row counts it (routed, refused, and the receipt the page sends back); the clip draws when the gateway sends the action
// back. These are the words the Support portrait section shows under the buttons, one line per press, from the answer:
// the action routed back, the router's refusal (`avatar_action_refused <reason>`), a queue refusal for a named session
// (`avatar_session_*`), the forwarded action's own answer (`avatar_forwarded`), or no answer at all. Pure.
import { avatarForwardedLine, type AvatarForwardedEvent } from '@voidfab/vulpine-voice-client';
import { NO_LINK } from './actionGate';

/** How long a sent clip waits for its answer before the line says none came (the gateway's own forward wait is 5 s). */
export const AVATAR_ANSWER_MS = 5_000;

/** The line's tone: sent and waiting, routed back, refused, or no answer. */
export type AvatarSendTone = 'waiting' | 'routed' | 'refused' | 'quiet';

import type { AvatarActionPayload } from '../portrait/avatarRequest';

/** The last clip press sent through the gateway, as the section shows it. */
export type AvatarSendStatus = { name: string; tone: AvatarSendTone; line: string };

/** A clip press's name: the animation it plays, or the verb (`clear`). */
export function avatarSendName(action: AvatarActionPayload): string {
  if (typeof action.animation === 'string' && action.animation) return action.animation;
  if (typeof action.name === 'string' && action.name) return action.name;
  return typeof action.type === 'string' && action.type ? action.type : 'action';
}

/** The press went out; the answer is pending. */
export function avatarSentStatus(name: string): AvatarSendStatus {
  return { name, tone: 'waiting', line: `sent ${name} through the gateway; waiting for its answer` };
}

/** Nothing went out: no link (or the Core refused the frame before the wire). */
export function avatarUnsentStatus(name: string): AvatarSendStatus {
  return { name, tone: 'refused', line: `${NO_LINK} ${name} not sent.` };
}

/** Linked, but the gateway's hello does not offer `avatar_action` (an older gateway): the Core sends nothing. */
export function avatarUnofferedStatus(name: string): AvatarSendStatus {
  return { name, tone: 'refused', line: `${name} not sent: this gateway does not offer avatar actions` };
}

/** The gateway's router sent the action back to this page: it counted it as routed, and the page draws it. */
export function avatarRoutedStatus(name: string): AvatarSendStatus {
  return { name, tone: 'routed', line: `routed: the gateway sent ${name} back; drawn here` };
}

/** An `error` answered to the requester: the router's refusal word, or a named session's queue refusal. */
export function avatarRefusedStatus(name: string, code: string, message: string): AvatarSendStatus {
  const prefix = `${code}: `;
  const reason = message.startsWith(prefix) ? message.slice(prefix.length) : message;
  const word = code === 'avatar_action_refused' ? reason.trim() || 'refused' : code;
  return { name, tone: 'refused', line: `refused: ${word}` };
}

/** A forwarded action's answer (a press naming another session): routed, refused, queued or gone. */
export function avatarForwardedStatus(name: string, event: AvatarForwardedEvent): AvatarSendStatus {
  const { ok, line } = avatarForwardedLine(event);
  const tone: AvatarSendTone = event.outcome === 'queued' ? 'quiet' : ok ? 'routed' : 'refused';
  return { name, tone, line };
}

/** No answer within AVATAR_ANSWER_MS: an older gateway, or a router that dropped it without a word. */
export function avatarQuietStatus(name: string): AvatarSendStatus {
  return { name, tone: 'quiet', line: `sent ${name}; no answer in ${AVATAR_ANSWER_MS / 1000} s` };
}

/** Whether an error event is an answer to an avatar action this page sent (never the session's own error). */
export function isAvatarAnswerError(code: string | undefined): code is string {
  return typeof code === 'string' && (code === 'avatar_action_refused' || code.startsWith('avatar_session_'));
}

/** Whether a routed `avatar_action` coming back is the one a pending press sent (its animation, or its verb). */
export function answersAvatarSend(pending: string | null, action: AvatarActionPayload): boolean {
  return pending !== null && avatarSendName(action) === pending;
}

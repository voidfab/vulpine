// The Glyph's Operations settings Vigil's drawer
// lacked: Look → Support portrait → "Avatar follows
// replies" (the motion-plan switch), Voice → Persona → Voice (the gateway's voice profiles), Session → Room (the
// label this page declares at hello) and Session's reconnect.
import { useEffect, useState, type FormEvent } from 'react';
import { cleanDisplayText } from '../../displaySanitize';
import type { VigilSession } from '../../session/useVigilSession';
import { motionPlanLine, NO_VOICE_PROFILES, ROOM_MAX, roomLabel, roomLine, voiceBlocked, voiceChoices, voiceLine } from '../../session/sessionChoices';
import type { VigilOptions } from '../vigilOptions';

/** Look → Support portrait → Avatar follows replies: on by default; off asks the gateway to stop planning for this session. */
export function MotionPlanSwitch({ options }: { options: VigilOptions }) {
  const on = options.settings.motionPlan;
  return <>
    <label className="opsToggle optionMotionPlan"><input id="vigil-motion-plan" type="checkbox" checked={on} onChange={(event) => options.setMotionPlan(event.target.checked)} /> Avatar follows replies</label>
    <p className="operationsHint" data-line="motion-plan">{motionPlanLine(on)} The Admin&apos;s session row shows it; <code>?motionPlan=0</code> turns it off for one load.</p>
  </>;
}

/** Voice → Persona → Voice: the persona's voices as the gateway lists them; a pick reopens the session with it. */
export function VoicePicker({ session }: { session: Pick<VigilSession, 'voiceProfiles' | 'switchVoice' | 'connected'> }) {
  // a stand-in session (the showcase's scripted call, a test's) may carry no profiles: the gateway listed none
  const profiles = session.voiceProfiles ?? NO_VOICE_PROFILES;
  const choices = voiceChoices(profiles);
  const blocked = voiceBlocked(profiles, session.connected);
  const value = profiles.pending?.voice ?? profiles.currentVoice;
  const effectiveLine = voiceLine({
    ...profiles,
    currentVoice: cleanDisplayText(profiles.currentVoice),
    currentVoiceLabel: cleanDisplayText(profiles.currentVoiceLabel),
    voiceSource: cleanDisplayText(profiles.voiceSource),
  });
  return <>
    <label className="opsModel optionVoice"><span>Voice</span>
      <select id="vigil-voice" value={value} disabled={blocked !== null} title={blocked ?? undefined} onChange={(event) => session.switchVoice(event.target.value)}>
        {choices.length ? choices.map((voice) => <option key={voice.id} value={voice.id}>{cleanDisplayText(voice.label) || cleanDisplayText(voice.id)}</option>) : <option value="">the gateway&apos;s voice</option>}
      </select>
    </label>
    <p className="operationsHint" data-line="voice">{effectiveLine}{blocked ? ` ${blocked}` : ' Changing it opens a fresh session with the same persona and brain.'}</p>
  </>;
}

/** Session → Room: the label this page declares (kitchen, office), applied by binding again; empty is the gateway's default. */
export function RoomSection({ options, session }: { options: VigilOptions; session: Pick<VigilSession, 'room' | 'connected'> }) {
  const room = cleanDisplayText(session.room ?? '');
  const [draft, setDraft] = useState(room);
  useEffect(() => setDraft(room), [room]);
  const label = roomLabel(draft);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (label !== null && label !== room) options.applyRoom(label);
  };
  return <section className="operationsSection vigilOptions" data-options="room">
    <h3>Room</h3>
    <form className="opsModel optionRoom" onSubmit={submit}>
      <label htmlFor="vigil-room"><span>Room</span></label>
      <input id="vigil-room" type="text" value={draft} maxLength={ROOM_MAX} placeholder="the gateway's default" spellCheck={false} autoComplete="off" autoCapitalize="none" onChange={(event) => setDraft(event.target.value)} />
      <button type="submit" disabled={label === null || label === room}>set room</button>
    </form>
    <p className="operationsHint" data-line="room" data-tone={label === null ? 'blocked' : undefined}>{label === null ? 'A room is a label: letters, digits, - and _ (never an address).' : roomLine(room, session.connected)}</p>
    <p className="operationsHint">A request from this page tells the gateway you are in this room (its room presence, which room-aware lines and watches read). Setting it binds again (no reload). Remembered; <code>?room=</code> wins for one load.</p>
  </section>;
}

import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { cleanDisplayText } from '../displaySanitize';
import { cameraOptionLabel } from '../effects/cameraChoice';
import { canConfirmDeviceChoice, deviceChoiceLifecycle, deviceOptionMeta, resolveSelectableChoice } from '../deviceSelection';
import { observingLine } from '../frame/parts';
import { DEFAULT_LIVE2D_PATH } from '../live2d/modelFiles';
import { ModelDropdown } from '../ModelDropdown';
import { characterFor } from '../portrait/faceFrames';
import { DEFAULT_CLIPS_PATH } from '../portrait/portraitSetting';
import { portraitSettingOf, type PortraitChoice } from '../settings';
import type { VigilSession } from '../session/useVigilSession';
import type { VigilOptions } from './vigilOptions';
import type { ParticipantParty, WorkspaceMode } from '../frame/types';
import { WorkspaceProfileDialog } from './WorkspaceProfileDialog';
import './WorkspaceProfileControls.css';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;
type ProfilePortraitKind = 'portrait' | 'clip' | 'live2d';

export type WorkspaceProfileControlsProps = {
  party: 'assistant' | 'user';
  options: VigilOptions;
  session: VigilSession;
  avatar: { enabled: boolean; load: () => void; unload: () => void };
  openMemory: () => void;
  mode?: WorkspaceMode;
};

const CAMERA_STATE_SUMMARIES: Record<VigilOptions['camera']['state'], string> = {
  off: 'Camera off',
  starting: 'Starting camera…',
  live: 'Camera on',
  denied: 'Camera permission needed',
  'no-device': 'No camera found',
  'phone-only': 'Choose a camera',
  unsupported: 'Camera unavailable',
  error: 'Camera failed to start',
};

function cameraStateSummary(state: VigilOptions['camera']['state']): string {
  return Object.hasOwn(CAMERA_STATE_SUMMARIES, state) ? CAMERA_STATE_SUMMARIES[state] : 'Camera unavailable';
}

function isProfilePortraitKind(value: string): value is ProfilePortraitKind {
  return value === 'portrait' || value === 'clip' || value === 'live2d';
}

function currentOrigin(): string {
  return typeof window !== 'undefined' && typeof window.location?.origin === 'string' ? window.location.origin : '';
}

function formatEmoteLabel(name: string): string {
  const clean = cleanDisplayText(name);
  return clean.replace(/^Emote-/, '').toLowerCase() || clean || 'emote';
}

function assistantBlockedReason(readOnly: boolean, connected: boolean): string {
  if (readOnly) return 'This conversation is read only. Assistant and brain changes are off here.';
  return connected ? '' : 'Connect to change the assistant or brain model.';
}

function assistantPersonaName(supportCharacter: string, characters: VigilSession['characters']): string {
  const display = characterFor(supportCharacter, characters)?.displayName ?? '';
  return cleanDisplayText(display) || cleanDisplayText(supportCharacter);
}

function avatarStatusLine(enabled: boolean, portraitStatus: string): string {
  if (!enabled) return 'Avatar unloaded.';
  return cleanDisplayText(portraitStatus) || 'Avatar enabled; waiting for its status.';
}

function failureWords(failure: unknown): string {
  try {
    return cleanDisplayText(failure instanceof Error ? failure.message : String(failure)) || 'Action failed.';
  } catch {
    // REASON: Hostile thrown objects with poisoned getters or null prototypes fail closed to a safe error line.
    return 'Action failed.';
  }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && typeof Reflect.get(value, 'then') === 'function';
}

function useSafeActionError() {
  const [error, setErrorState] = useState('');
  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const setError = (message: string) => {
    seqRef.current += 1;
    setErrorState(message);
  };
  const clearError = () => setError('');
  const run = (action: () => unknown) => {
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    setErrorState('');
    try {
      const result = action();
      if (isPromiseLike(result)) {
        void Promise.resolve(result).catch((failure) => {
          if (mountedRef.current && seqRef.current === seq) setErrorState(failureWords(failure));
        });
      }
    } catch (failure) {
      setErrorState(failureWords(failure));
    }
  };
  return { error, setError, clearError, run };
}

/** Configuration leaves the paired track intact. Only the lightweight dialog mounts, never another media preview. */
function ProfileDisclosure({ label, party, mode, children }: { label: string; party: ParticipantParty; mode: WorkspaceMode; children: ReactNode | ((close: () => void) => ReactNode) }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // ModelDropdown owns the first Escape; the enclosing Settings owns the one after this disclosure closes.
    if (!open || event.defaultPrevented || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  return <div className="workspaceProfileDisclosure" onKeyDown={onKeyDown}>
    <button className="workspaceProfileButton" type="button" ref={opener} aria-expanded={open} aria-controls={`${id}-panel`} onClick={() => {
      if (open) close();
      else { opener.current?.focus({ preventScroll: true }); setOpen(true); }
    }}>{label}</button>
    {open && <WorkspaceProfileDialog id={`${id}-panel`} label={label} party={party} mode={mode} onClose={close}>{typeof children === 'function' ? children(close) : children}</WorkspaceProfileDialog>}
  </div>;
}

/** Escape from a focused model option also belongs to the picker, not its enclosing disclosure/dialog. */
function BrainModel({ session, blocked }: { session: VigilSession; blocked: string }) {
  const [version, setVersion] = useState(0);
  const root = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => { if (version) root.current?.querySelector<HTMLButtonElement>('.modelDropdownButton')?.focus({ preventScroll: true }); }, [version]);
  const dismiss = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !root.current?.querySelector('.modelDropdownMenu')) return;
    event.preventDefault();
    event.stopPropagation();
    setVersion((previous) => previous + 1);
  };
  return <fieldset className="workspaceProfileGroup" ref={root} disabled={Boolean(blocked)} title={blocked || undefined} onKeyDown={dismiss}>
    <legend>Brain model</legend>
    <ModelDropdown key={`${Boolean(blocked)}-${version}`} value={session.llmModel || ''} models={session.availableModels} onChange={(model) => { if (!blocked) session.switchModel(model); }} />
  </fieldset>;
}

function Live2DActions({ options, id, runAction }: { options: VigilOptions; id: string; runAction: (action: () => unknown) => void }) {
  return <>
    {options.live2d.emotes.length > 0 && <div className="workspaceProfileActions" role="group" aria-label="Live2D expressions">
      {options.live2d.emotes.map((name, index) => (
        <button className="workspaceProfileButton" key={`${name}-${index}`} type="button" aria-pressed={options.live2d.worn === name} onClick={() => runAction(() => options.live2d.wear(name))}>{formatEmoteLabel(name)}</button>
      ))}
      <button className="workspaceProfileButton" type="button" aria-pressed={options.live2d.worn === null} onClick={() => runAction(() => options.live2d.wear(null))}>Rest expression</button>
    </div>}
    <label className="workspaceProfileCheck" htmlFor={`${id}-hood`}><input id={`${id}-hood`} type="checkbox" checked={options.settings.avatarHood} onChange={(event) => runAction(() => options.update('avatarHood', event.target.checked))} /><span>Hood on</span></label>
  </>;
}

function ClipRigActions({ options, session, readOnly, id, runAction }: {
  options: VigilOptions;
  session: VigilSession;
  readOnly: boolean;
  id: string;
  runAction: (action: () => unknown) => void;
}) {
  const blocked = options.clipRoute && (readOnly || !session.connected);
  const blockedHint = readOnly ? 'This conversation is read only.' : 'Connect to send clips through the gateway.';
  const play = (action: JsonRecord) => {
    if (blocked) return;
    runAction(() => (options.clipRoute ? session.sendAvatar(action) : session.requestAvatar(action)));
  };
  const avatarSendLine = options.clipRoute && session.avatarSend ? cleanDisplayText(session.avatarSend.line) : '';
  return <>
    <div className="workspaceProfileActions" role="group" aria-label="Avatar clips">
      {options.rigNames.map((name, index) => (
        <button className="workspaceProfileButton" key={`${name}-${index}`} type="button" disabled={blocked} onClick={() => play({ type: 'play_animation', animation: name })}>{cleanDisplayText(name) || 'clip'}</button>
      ))}
      <button className="workspaceProfileButton" type="button" disabled={blocked} onClick={() => play({ type: 'clear' })}>Clear animation</button>
    </div>
    <label className="workspaceProfileCheck" htmlFor={`${id}-route`}><input id={`${id}-route`} type="checkbox" checked={options.clipRoute} onChange={(event) => runAction(() => options.setClipRoute(event.target.checked))} /><span>Send clips through the gateway</span></label>
    {avatarSendLine && <p className="workspaceProfileHint" role="status">{avatarSendLine}</p>}
    {blocked && <p className="workspaceProfileHint">{blockedHint}</p>}
  </>;
}

function AvatarActions({ options, session, enabled, readOnly, runAction }: {
  options: VigilOptions;
  session: VigilSession;
  enabled: boolean;
  readOnly: boolean;
  runAction: (action: () => unknown) => void;
}) {
  const id = useId();
  if (!enabled) return null;
  if (options.settings.portrait.kind === 'live2d') return <Live2DActions options={options} id={id} runAction={runAction} />;
  if (options.settings.portrait.kind !== 'clip' || !options.rigNames.length) return null;
  return <ClipRigActions options={options} session={session} readOnly={readOnly} id={id} runAction={runAction} />;
}

function AvatarSource({ options, session, avatar, readOnly, draft, setDraft }: Pick<WorkspaceProfileControlsProps, 'options' | 'session' | 'avatar'> & {
  readOnly: boolean; draft: PortraitChoice; setDraft: (draft: PortraitChoice) => void;
}) {
  const id = useId();
  const { error, setError, clearError, run } = useSafeActionError();
  const load = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const choice: PortraitChoice = {
      ...draft,
      folder: draft.folder.trim() || DEFAULT_CLIPS_PATH,
      model: draft.model.trim() || DEFAULT_LIVE2D_PATH,
    };
    if (portraitSettingOf(choice, currentOrigin()) === 'refused') {
      setError('Use a served folder or an http(s) model URL, not a local file or another URL scheme.');
      return;
    }
    run(() => {
      options.update('portrait', choice);
      return avatar.load();
    });
  };
  return <>
    <form className="workspaceProfileForm" onSubmit={load}>
      <label className="workspaceProfileField" htmlFor={`${id}-source`}><span>Avatar source</span>
        <select className="workspaceProfileInput" id={`${id}-source`} value={draft.kind} onChange={(event) => {
          const kind = event.target.value;
          if (isProfilePortraitKind(kind)) { setDraft({ ...draft, kind }); clearError(); }
        }}><option value="portrait">Faces</option><option value="clip">Clip</option><option value="live2d">Live2D</option></select><span className="workspaceProfileSelectArrow" aria-hidden="true">⌄</span>
      </label>
      {draft.kind === 'clip' && <label className="workspaceProfileField" htmlFor={`${id}-folder`}><span>Clip folder</span><input className="workspaceProfileInput" id={`${id}-folder`} type="text" value={draft.folder} placeholder={DEFAULT_CLIPS_PATH} spellCheck={false} autoComplete="off" onChange={(event) => { setDraft({ ...draft, folder: event.target.value }); clearError(); }} /></label>}
      {draft.kind === 'live2d' && <label className="workspaceProfileField" htmlFor={`${id}-model`}><span>Live2D model</span><input className="workspaceProfileInput" id={`${id}-model`} type="text" value={draft.model} placeholder={`${DEFAULT_LIVE2D_PATH} or a .model3.json URL`} spellCheck={false} autoComplete="off" onChange={(event) => { setDraft({ ...draft, model: event.target.value }); clearError(); }} /></label>}
      <p className="workspaceProfileHint">Avatar source changes apply only when you choose Load avatar. Assets must already be available at a served folder or .model3.json URL; this control does not install models.</p>
      <div className="workspaceProfileActions"><button className="workspaceProfileButton" data-primary type="submit">Load avatar</button><button className="workspaceProfileButton" type="button" disabled={!avatar.enabled} onClick={() => run(() => avatar.unload())}>Unload avatar</button></div>
      {error && <p className="workspaceProfileError" role="alert">{error}</p>}
    </form>
    <AvatarActions options={options} session={session} enabled={avatar.enabled} readOnly={readOnly} runAction={run} />
    <label className="workspaceProfileCheck" htmlFor={`${id}-ascii`}><input id={`${id}-ascii`} type="checkbox" checked={options.settings.effect.kind === 'ascii'} onChange={(event) => run(() => options.update('effect', { ...options.settings.effect, kind: event.target.checked ? 'ascii' : 'none' }))} /><span>ASCII effect</span></label>
    <p className="workspaceProfileHint">The effect uses your existing settings for the avatar and camera; reduced motion turns it off.</p>
  </>;
}

function AssistantProfileBody({ options, session, avatar, readOnly, blocked, draft, setDraft, openMemory, close }: Omit<WorkspaceProfileControlsProps, 'party' | 'mode'> & {
  readOnly: boolean;
  blocked: string;
  draft: PortraitChoice;
  setDraft: (draft: PortraitChoice) => void;
  close: () => void;
}) {
  const pendingModel = cleanDisplayText(session.pendingModel);
  const sessionError = session.error ? cleanDisplayText(session.error) : '';
  return <>
    <div className="workspaceProfileActions"><button className="workspaceProfileButton" type="button" disabled={Boolean(blocked)} title={blocked || undefined} onClick={() => { if (!blocked) { close(); openMemory(); } }}>Change assistant</button></div>
    {blocked && <p className="workspaceProfileHint">{blocked}</p>}
    <BrainModel session={session} blocked={blocked} />
    {pendingModel && <p className="workspaceProfileHint" role="status">Requested {pendingModel}; waiting for gateway confirmation.</p>}
    {sessionError && <p className="workspaceProfileError" role="status">{sessionError}</p>}
    <AvatarSource options={options} session={session} avatar={avatar} readOnly={readOnly} draft={draft} setDraft={setDraft} />
  </>;
}

function AssistantProfile(props: Omit<WorkspaceProfileControlsProps, 'party'>) {
  const { options, session, avatar } = props;
  const { portrait } = options.settings;
  const [draft, setDraft] = useState<PortraitChoice>(portrait);
  // The draft outlives the configuration dialog, while another instance's committed source still reaches it.
  useEffect(() => { setDraft({ kind: portrait.kind, folder: portrait.folder, model: portrait.model }); }, [portrait.kind, portrait.folder, portrait.model]);
  const readOnly = observingLine(session) !== '';
  const blocked = assistantBlockedReason(readOnly, session.connected);
  const persona = assistantPersonaName(session.supportCharacter, session.characters);
  const statusLine = avatarStatusLine(avatar.enabled, options.portraitStatus);
  return <div className="workspaceProfile" data-workspace-profile="assistant">
    <p className="workspaceProfileIdentity">{persona}</p>
    <p className="workspaceProfileStatus" role="status" data-avatar-enabled={avatar.enabled}>{statusLine}</p>
    <ProfileDisclosure label="Model & profile" party="assistant" mode={props.mode ?? 'screen'}>{(close) => (
      <AssistantProfileBody options={options} session={session} avatar={avatar} readOnly={readOnly} blocked={blocked} draft={draft} setDraft={setDraft} openMemory={props.openMemory} close={close} />
    )}</ProfileDisclosure>
  </div>;
}

type CameraPickerState = {
  on: boolean;
  summary: string;
  lifecyclePhase: string;
  unlisted: boolean;
  savedValue: string;
  savedLabel: string;
  selectValue: string;
};

function resolveSavedCameraSelection(camera: VigilOptions['camera'], id: string) {
  const savedDeviceId = camera.choice.deviceId.trim();
  const savedLabel = cleanDisplayText(camera.choice.deviceLabel);
  const known = savedDeviceId !== '' && canConfirmDeviceChoice(camera.cameras, 'videoinput', camera.choice.deviceId);
  const unlisted = !known && Boolean(savedDeviceId || savedLabel);
  const savedValue = savedDeviceId ? camera.choice.deviceId : `${id}-saved`;
  let selectValue = '';
  if (known) selectValue = camera.choice.deviceId;
  else if (unlisted) selectValue = savedValue;
  return { savedDeviceId, savedLabel, unlisted, savedValue, selectValue };
}

function resolveCameraPickerState(camera: VigilOptions['camera'], id: string): CameraPickerState {
  const on = camera.state === 'starting' || camera.state === 'live';
  const saved = resolveSavedCameraSelection(camera, id);
  const lifecycle = deviceChoiceLifecycle({
    devices: camera.cameras,
    kind: 'videoinput',
    selectedDeviceId: saved.savedDeviceId ? camera.choice.deviceId : '',
    active: camera.state === 'live',
    permission: camera.state === 'denied' ? 'denied' : 'granted',
  });
  return {
    on,
    summary: cameraStateSummary(camera.state),
    lifecyclePhase: lifecycle.phase,
    unlisted: saved.unlisted,
    savedValue: saved.savedValue,
    savedLabel: saved.savedLabel,
    selectValue: saved.selectValue,
  };
}

function CameraDeviceSelect({ id, camera, picker, run }: {
  id: string;
  camera: VigilOptions['camera'];
  picker: CameraPickerState;
  run: (action: () => unknown) => void;
}) {
  return <label className="workspaceProfileField" htmlFor={`${id}-device`}><span>Camera device</span>
    <select className="workspaceProfileInput" id={`${id}-device`} value={picker.selectValue} onChange={(event) => {
      const nextId = event.target.value;
      if (picker.unlisted && nextId === picker.savedValue) return;
      const picked = resolveSelectableChoice(camera.cameras, 'videoinput', nextId);
      if (picked) run(() => camera.choose(picked));
    }}>
      <option value="">Automatic (this Mac’s camera, never an iPhone)</option>
      {picker.unlisted && <option value={picker.savedValue} disabled>{picker.savedLabel || 'Saved camera'} (saved; not listed)</option>}
      {camera.cameras.map((device, index) => {
        const option = deviceOptionMeta(device, 'videoinput', cameraOptionLabel(device, index));
        return <option key={`${device.deviceId}-${index}`} value={device.deviceId} disabled={!option.selectable}>{option.label}</option>;
      })}
    </select>
    <span className="workspaceProfileSelectArrow" aria-hidden="true">⌄</span>
  </label>;
}

function CameraSettingsPanel({ id, camera, picker, error, run, toggleCamera }: {
  id: string;
  camera: VigilOptions['camera'];
  picker: CameraPickerState;
  error: string;
  run: (action: () => unknown) => void;
  toggleCamera: () => void;
}) {
  return <>
    <div className="workspaceProfileActions"><button className="workspaceProfileButton" type="button" data-primary={!picker.on || undefined} onClick={toggleCamera}>{picker.on ? 'Stop camera' : 'Start camera'}</button></div>
    <p className="workspaceProfileStatus" role="status">Camera: {cleanDisplayText(camera.word)}</p>
    {error && <p className="workspaceProfileError" role="alert">{error}</p>}
    <p className="workspaceProfileHint">Local camera preview, video only. No microphone audio is captured by this preview.</p>
    <CameraDeviceSelect id={id} camera={camera} picker={picker} run={run} />
    <div className="workspaceProfileActions"><button className="workspaceProfileButton" type="button" onClick={() => run(camera.refresh)}>Refresh cameras</button></div>
    <p className="workspaceProfileHint">Automatic skips Continuity iPhone cameras. Choose an iPhone explicitly to use it. Names may appear only after permission. Changing the device restarts an active preview, but never starts an off camera.</p>
    <p className="workspaceProfileHint">Only the device choice is remembered. Start camera asks for video permission; Stop camera also cancels a pending request.</p>
  </>;
}

function CameraProfile({ options, mode }: Pick<WorkspaceProfileControlsProps, 'options' | 'mode'>) {
  const id = useId();
  const { camera } = options;
  const { error, run } = useSafeActionError();
  const picker = resolveCameraPickerState(camera, id);
  const toggleCamera = () => run(picker.on ? camera.stop : camera.start);
  return <div className="workspaceProfile" data-workspace-profile="user" data-device-lifecycle={picker.lifecyclePhase}>
    <div className="workspaceProfileActions"><button className="workspaceProfileButton" type="button" onClick={toggleCamera}>{picker.on ? 'Stop camera' : 'Start camera'}</button></div>
    <p className="workspaceProfileStatus" role="status" data-camera-state={camera.state}>{picker.summary}</p>
    {error && <p className="workspaceProfileError" role="alert">{error}</p>}
    <p className="workspaceProfileHint">Video only. No microphone audio.</p>
    <ProfileDisclosure label="Camera settings" party="user" mode={mode ?? 'screen'}>
      <CameraSettingsPanel id={id} camera={camera} picker={picker} error={error} run={run} toggleCamera={toggleCamera} />
    </ProfileDisclosure>
  </div>;
}

/** Lightweight controls only. The primary frame owns the single portrait/camera renderer and its resource lifetime. */
export function WorkspaceProfileControls(props: WorkspaceProfileControlsProps) {
  return props.party === 'assistant'
    ? <AssistantProfile options={props.options} session={props.session} avatar={props.avatar} openMemory={props.openMemory} mode={props.mode} />
    : <CameraProfile options={props.options} mode={props.mode} />;
}

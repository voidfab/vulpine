// Operations → Look's options: the support portrait (the faces or the
// fox from a clip folder, its roam wait, one button per clip while the fox draws), the effect (none or ASCII with
// its cell, tint and scan) and the camera in the You position. Each is remembered in this browser and mirrored by
// the URL (src/settings.ts); `?portrait=`, `?clips=`, `?roamAfter=` and `?effect=` still win for one page load.
import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { cleanDisplayText } from '../../displaySanitize';
import { DEFAULT_CLIPS_PATH } from '../../portrait/portraitSetting';
import { DEFAULT_LIVE2D_PATH } from '../../live2d/modelFiles';
import { RIG_ROAM_AFTER_MS } from '../../portrait/manifest';
import { ROAM_AFTER_CHOICES, type EffectChoice, type PortraitChoice } from '../../settings';
import type { AvatarSendStatus, AvatarSendTone } from '../../session/avatarSend';
import type { VigilSession } from '../../session/useVigilSession';
import type { CameraState } from '../../effects/useCamera';
import type { VigilOptions } from '../vigilOptions';
import { canConfirmDeviceChoice, deviceChoiceLifecycle, resolveSelectableChoice } from '../../deviceSelection';
import { listCameraDeviceOptions } from '../operationsShared';
import { MotionPlanSwitch } from './ParityOptions';
import { MoreOptions } from '../MoreOptions';
import { ASCII_CELL_MIN } from '../../effects/asciiShader';

type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { [key: string]: JsonValue };
type JsonRecord = Record<string, JsonValue>;
type PortraitOptionKind = 'portrait' | 'clip' | 'live2d';
type EffectKnobKey = keyof Omit<EffectChoice, 'kind'>;

const ROAM_AFTER_MAX_MS = 3_600_000;
const ASCII_CELL_MAX = 32;
const PORTRAIT_CHOICES: readonly (readonly [PortraitOptionKind, string])[] = [
  ['portrait', 'faces'],
  ['clip', 'fox (clip rig)'],
  ['live2d', 'Live2D model'],
];
const EFFECT_CHOICES: readonly (readonly [EffectChoice['kind'], string])[] = [
  ['none', 'none'],
  ['ascii', 'ascii'],
];
const CAMERA_CHOICES: readonly (readonly ['off' | 'on', string])[] = [
  ['off', 'off'],
  ['on', 'on'],
];
const AVATAR_SEND_TONES: readonly AvatarSendTone[] = ['waiting', 'routed', 'refused', 'quiet'];
const CAMERA_STATES: readonly CameraState[] = ['off', 'starting', 'live', 'denied', 'no-device', 'phone-only', 'unsupported', 'error'];
const EFFECT_KNOB_BOUNDS: Record<EffectKnobKey, readonly [number, number]> = {
  cell: [ASCII_CELL_MIN, ASCII_CELL_MAX],
  tint: [0, 1],
  scanlines: [0, 1],
};

function clampKnobValue(value: number, min: number, max: number): number {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return 0;
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  if (typeof value !== 'number' || !Number.isFinite(value)) return lo;
  return Math.min(hi, Math.max(lo, value));
}

function parseKnobInput(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? clampKnobValue(parsed, min, max) : null;
}

function sanitizeRoamAfterValue(ms: number): number {
  return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms <= ROAM_AFTER_MAX_MS
    ? Math.round(ms)
    : RIG_ROAM_AFTER_MS;
}

function roamChoicesFor(currentMs: number): readonly number[] {
  return ROAM_AFTER_CHOICES.includes(currentMs) ? ROAM_AFTER_CHOICES : [...ROAM_AFTER_CHOICES, currentMs];
}

function safeAvatarSendTone(tone: string | null | undefined): AvatarSendTone | undefined {
  return AVATAR_SEND_TONES.find((candidate) => candidate === tone);
}

function safeCameraState(state: string | null | undefined): CameraState {
  return CAMERA_STATES.find((candidate) => candidate === state) ?? 'error';
}

function portraitMoreSummary(kind: PortraitChoice['kind']): string {
  if (kind === 'clip') return 'clip folder, roam, replies';
  return kind === 'live2d' ? 'model folder, replies' : 'avatar follows replies';
}

/** A roam wait's words: off, 10 s, 45 s (default), 5 min, or any other wait a link carried. */
export function roamAfterLabel(ms: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return 'off';
  const words = ms >= 60_000 && ms % 60_000 === 0 ? `${ms / 60_000} min` : `${Math.round(ms / 100) / 10} s`;
  return ms === RIG_ROAM_AFTER_MS ? `${words} (default)` : words;
}

function Choice<T extends string>({ label, value, choices, onChoose }: { label: string; value: T; choices: readonly (readonly [T, string])[]; onChoose: (value: T) => void }) {
  const select = (next: T) => {
    if (choices.some(([id]) => id === next)) onChoose(next);
  };
  return <div className="moodChips" role="radiogroup" aria-label={label}>
    {choices.map(([id, words]) => <button key={id} type="button" role="radio" aria-checked={value === id} className={value === id ? 'armed' : ''} onClick={() => select(id)}>{words}</button>)}
  </div>;
}

/** The clip folder field: typed freely, loaded on "load" or Enter (not on every key, which would fetch each time). */
function FolderField({ folder, onUse, id = 'vigil-clip-folder', label = 'Clip folder', fallback = DEFAULT_CLIPS_PATH, placeholder = `${DEFAULT_CLIPS_PATH} (vulpi v4 through vigil_serve)` }: {
  folder: string; onUse: (folder: string) => void; id?: string; label?: string; fallback?: string; placeholder?: string;
}) {
  const [draft, setDraft] = useState(folder);
  useEffect(() => setDraft(folder), [folder]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onUse(draft.trim() || fallback);
  };
  return <form className="opsModel optionFolder" onSubmit={submit}>
    <label htmlFor={id}><span>{label}</span></label>
    <input id={id} type="text" value={draft} placeholder={placeholder} spellCheck={false} autoComplete="off" onChange={(event) => setDraft(event.target.value)} />
    <button type="submit">load</button>
  </form>;
}

/** The Live2D model's emotes as buttons (each wears it until the next pick; rest takes it off). */
function Live2DExpressions({ options }: { options: VigilOptions }) {
  const live2d = options.live2d;
  if (!live2d || !live2d.emotes.length) return null;
  const { emotes, wear, worn } = live2d;
  return <>
    <div className="operationsActions optionExpressions" role="group" aria-label="Live2D expressions">
      {emotes.map((name, index) => {
        const clean = cleanDisplayText(name);
        const label = clean.replace(/^Emote-/, '').toLowerCase() || clean || 'emote';
        return <button key={`${name}-${index}`} type="button" aria-pressed={worn === name} className={worn === name ? 'armed' : ''} onClick={() => wear(name)}>{label}</button>;
      })}
      <button type="button" aria-pressed={worn === null} onClick={() => wear(null)}>rest</button>
    </div>
    <p className="operationsHint">The expression question&apos;s options are the model&apos;s own Emote names. The decision model picks among them through the gateway&apos;s routed set_expression (Vigil declares them once the model loads); each button wears one here.</p>
  </>;
}

/** What the clip buttons need of the session: the page-only request, and the gateway's send and answer. */
type ClipSession = Pick<VigilSession, 'requestAvatar' | 'sendAvatar' | 'avatarSend'>;

function AvatarClipsBar({ rigNames, onPlay }: { rigNames: readonly string[]; onPlay: (action: JsonRecord) => void }) {
  if (!rigNames.length) return null;
  return <div className="operationsActions optionClips" role="group" aria-label="Avatar clips">
    {rigNames.map((name, index) => <button key={`${name}-${index}`} type="button" onClick={() => onPlay({ type: 'play_animation', animation: name })}>{cleanDisplayText(name) || 'clip'}</button>)}
    <button type="button" onClick={() => onPlay({ type: 'clear' })}>clear</button>
  </div>;
}

function PortraitFolderField({ portrait, onUpdate }: { portrait: PortraitChoice; onUpdate: (next: PortraitChoice) => void }) {
  if (portrait.kind === 'clip') {
    return <FolderField folder={portrait.folder} onUse={(folder) => onUpdate({ ...portrait, kind: 'clip', folder })} />;
  }
  if (portrait.kind === 'live2d') {
    return <FolderField id="vigil-live2d-model" label="Live2D model" folder={portrait.model} fallback={DEFAULT_LIVE2D_PATH}
      placeholder={`${DEFAULT_LIVE2D_PATH} (the dev server's VULPINE_VIGIL_LIVE2D_DIR) or a .model3.json`}
      onUse={(model) => onUpdate({ ...portrait, kind: 'live2d', model })} />;
  }
  return null;
}

function ClipRoamControl({
  roamAfterMs,
  roamNow,
  onChangeRoam,
  onToggleRoamNow,
}: {
  roamAfterMs: number;
  roamNow: boolean;
  onChangeRoam: (ms: number) => void;
  onToggleRoamNow: () => void;
}) {
  const safeRoamMs = sanitizeRoamAfterValue(roamAfterMs);
  const roamChoices = roamChoicesFor(safeRoamMs);
  return <div className="opsModel optionRoam">
    <label htmlFor="vigil-roam-after"><span>Roam after</span></label>
    <select id="vigil-roam-after" value={safeRoamMs} onChange={(event) => {
      const raw = event.target.value.trim();
      if (raw === '') return;
      const next = Number(raw);
      if (Number.isFinite(next) && roamChoices.includes(next)) onChangeRoam(next);
    }}>
      {roamChoices.map((ms) => <option key={ms} value={ms}>{roamAfterLabel(ms)}</option>)}
    </select>
    <button type="button" className={roamNow ? 'armed' : ''} aria-pressed={roamNow} onClick={onToggleRoamNow}>roam now</button>
  </div>;
}

function ClipRouteControls({
  clipRoute,
  avatarSend,
  onSetClipRoute,
}: {
  clipRoute: boolean;
  avatarSend: AvatarSendStatus | null | undefined;
  onSetClipRoute: (on: boolean) => void;
}) {
  const avatarSendLine = clipRoute && avatarSend ? cleanDisplayText(avatarSend.line) : '';
  return <>
    <label className="opsToggle optionClipRoute"><input id="vigil-clip-gateway" type="checkbox" checked={clipRoute} onChange={(event) => onSetClipRoute(event.target.checked)} /> send through the gateway</label>
    {avatarSendLine && avatarSend && <p className="operationsHint" data-line="clip-route" data-tone={safeAvatarSendTone(avatarSend.tone)}>{avatarSendLine}</p>}
    <p className="operationsHint">{clipRoute
      ? 'Each button goes to this page\'s own session as an avatar action: its router judges it, the Admin row counts it routed or refused with the receipt, and the clip draws when the gateway sends it back.'
      : 'Each button plays that clip once (a looping clip holds 4 s) on this page, as a routed avatar action would; the mirror above shows it.'}</p>
  </>;
}

function SupportPortraitMore({ options, vigil }: { options: VigilOptions; vigil: ClipSession }) {
  const { settings, update } = options;
  const kind = settings.portrait.kind;
  return <MoreOptions id="ops-more-portrait" holds={portraitMoreSummary(kind)}>
    <PortraitFolderField portrait={settings.portrait} onUpdate={(next) => update('portrait', next)} />
    <MotionPlanSwitch options={options} />
    {kind === 'clip' && <ClipRoamControl roamAfterMs={settings.roamAfterMs} roamNow={options.roamNow} onChangeRoam={(ms) => update('roamAfterMs', ms)} onToggleRoamNow={() => options.setRoamNow(!options.roamNow)} />}
    {kind === 'live2d' && <p className="operationsHint">The model and Cubism Core load from your disk, never from the build: run the dev server with <code>VULPINE_VIGIL_LIVE2D_DIR=&lt;model folder&gt;</code> and <code>VULPINE_VIGIL_LIVE2D_CORE=&lt;live2dcubismcore.min.js&gt;</code>. Its mouth follows the reply&apos;s voice; under reduced motion it holds still between picks. <code>?portrait=live2d&amp;live2d=</code> wins for one load.</p>}
    {options.rigNames.length > 0 && <ClipRouteControls clipRoute={options.clipRoute} avatarSend={vigil.avatarSend} onSetClipRoute={options.setClipRoute} />}
    <p className="operationsHint">The fox draws in every frame. On a dev server a folder on disk is <code>/@fs/&lt;path&gt;</code>. Remembered in this browser; <code>?portrait=</code>, <code>?clips=</code> and <code>?roamAfter=</code> win for one load.</p>
  </MoreOptions>;
}

function SupportPortraitSection({ options, vigil }: { options: VigilOptions; vigil: ClipSession }) {
  const { settings, update } = options;
  // "send through the gateway" on: a press goes to this page's own session's router (the Admin row
  // counts it) and draws when the gateway sends it back; off: it acts on this page only, as before
  const play = (action: JsonRecord) => (options.clipRoute && typeof vigil.sendAvatar === 'function' ? vigil.sendAvatar(action) : vigil.requestAvatar(action));
  const portraitStatus = cleanDisplayText(options.portraitStatus);
  const isLive2d = settings.portrait.kind === 'live2d';
  return <section className="operationsSection vigilOptions" data-options="portrait">
    <h3>Support portrait</h3>
    <Choice label="Support portrait" value={settings.portrait.kind} choices={PORTRAIT_CHOICES}
      onChoose={(kind) => update('portrait', { ...settings.portrait, kind })} />
    <p className="operationsHint" data-line="rig-status">{portraitStatus}</p>
    {isLive2d && <Live2DExpressions options={options} />}
    {isLive2d && <label className="opsToggle optionHood"><input id="vigil-avatar-hood" type="checkbox" checked={settings.avatarHood} onChange={(event) => update('avatarHood', event.target.checked)} /> Hood on</label>}
    <AvatarClipsBar rigNames={options.rigNames} onPlay={play} />
    <SupportPortraitMore options={options} vigil={vigil} />
  </section>;
}

/** How far along its track a knob sits (0-100 %), the styled track's filled part. */
export function knobFill(value: number, min: number, max: number): string {
  if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) return '0%';
  const share = (Math.min(max, Math.max(min, value)) - min) / (max - min);
  return `${Math.round(share * 1000) / 10}%`;
}

function Knob({ id, label, value, min, max, step, onChange }: { id: string; label: string; value: number; min: number; max: number; step: number; onChange: (value: number) => void }) {
  const safeValue = clampKnobValue(value, min, max);
  // SAFETY: CSS custom property --fill extends React CSSProperties inline style
  const fillStyle = { '--fill': knobFill(safeValue, min, max) } as CSSProperties;
  return <div className="opsModel optionKnob">
    <label htmlFor={id}><span>{label}</span></label>
    <input id={id} type="range" min={min} max={max} step={step} value={safeValue} style={fillStyle} onChange={(event) => {
      const next = parseKnobInput(event.target.value, min, max);
      if (next !== null) onChange(next);
    }} />
    <output htmlFor={id}>{Number.isInteger(safeValue) ? safeValue : safeValue.toFixed(2)}</output>
  </div>;
}

/**
 * What Decode at the cell's scale saves, in one line: the effects bench's decode peaks for thinking
 * (192 frames) at the quarter scale a 300 px portrait asks for.
 */
export const DECODE_NOTE = 'The fox\'s frames decode at the size the cells read, not full size first: thinking\'s decode peak drops from 7.9 to 5.1 MB. Off decodes full size, then scales.';

function EffectSection({ options }: { options: VigilOptions }) {
  const { settings, update } = options;
  const effect = settings.effect;
  const knob = (key: EffectKnobKey) => (value: number) => {
    if (!Object.hasOwn(EFFECT_KNOB_BOUNDS, key)) return;
    const [min, max] = EFFECT_KNOB_BOUNDS[key];
    update('effect', { ...effect, [key]: clampKnobValue(value, min, max) });
  };
  return <section className="operationsSection vigilOptions" data-options="effect">
    <h3>Effect</h3>
    <Choice label="Portrait effect" value={effect.kind} choices={EFFECT_CHOICES} onChoose={(kind) => update('effect', { ...effect, kind })} />
    {effect.kind === 'ascii' && <>
      <Knob id="vigil-ascii-cell" label="Cell" value={effect.cell} min={ASCII_CELL_MIN} max={ASCII_CELL_MAX} step={1} onChange={knob('cell')} />
      <MoreOptions id="ops-more-effect" holds="tint, scan, decode">
        <Knob id="vigil-ascii-tint" label="Tint" value={effect.tint} min={0} max={1} step={0.05} onChange={knob('tint')} />
        <Knob id="vigil-ascii-scan" label="Scan" value={effect.scanlines} min={0} max={1} step={0.05} onChange={knob('scanlines')} />
        <label className="opsToggle optionDecode"><input id="vigil-decode-at-scale" type="checkbox" checked={settings.decode.composeAtScale} onChange={(event) => update('decode', { composeAtScale: event.target.checked })} /> Decode at the cell&apos;s scale</label>
        <p className="operationsHint" data-line="decode-note">{DECODE_NOTE}</p>
      </MoreOptions>
    </>}
    <p className="operationsHint">The ASCII pass redraws the support portrait (and the camera) in cells; off under reduced motion. Its meter is on the Diagnostics tab. Remembered; <code>?effect=</code> wins for one load.</p>
  </section>;
}

function CameraSection({ options }: { options: VigilOptions }) {
  const { camera } = options;
  const state = safeCameraState(camera.state);
  const on = state === 'starting' || state === 'live';
  return <section className="operationsSection vigilOptions" data-options="camera">
    <h3>Camera</h3>
    <div className="opsModel optionCamera">
      <Choice label="Camera" value={on ? 'on' : 'off'} choices={CAMERA_CHOICES} onChoose={(next) => (next === 'on' ? camera.start() : camera.stop())} />
      <output data-line="camera-state" data-state={state}>{cleanDisplayText(camera.word)}</output>
    </div>
    <p className="operationsHint">Your camera in the You portrait; the effect follows it. It never starts on its own: one click each page load; only the device pick is remembered.</p>
    <MoreOptions id="ops-more-camera" holds="camera device">
      <CameraDeviceField camera={camera} />
    </MoreOptions>
  </section>;
}

/** The line automatic's menu entry reads: the Mac's own camera first, and never a Continuity iPhone unasked. */
export const AUTOMATIC_CAMERA_WORDS = 'automatic (this Mac\'s camera, never an iPhone)';

/**
 * The camera's device, picked like the microphone's input (Voice → Microphone). Automatic skips a
 * Continuity iPhone; choosing one here uses it. The pick is saved in this browser; a live camera reopens on it.
 */
function CameraDeviceField({ camera }: { camera: VigilOptions['camera'] }) {
  const { choice, cameras } = camera;
  const state = safeCameraState(camera.state);
  const known = choice.deviceId !== '' && canConfirmDeviceChoice(cameras, 'videoinput', choice.deviceId);
  const lifecycle = deviceChoiceLifecycle({
    devices: cameras,
    kind: 'videoinput',
    selectedDeviceId: choice.deviceId,
    active: state === 'live',
    permission: state === 'denied' ? 'denied' : 'granted',
  });
  const cleanChoiceLabel = cleanDisplayText(choice.deviceLabel);
  const cameraOptions = listCameraDeviceOptions(cameras);
  return <>
    <div className="opsModel optionCameraDevice" data-device-lifecycle={lifecycle.phase}>
      <label htmlFor="vigil-camera-device"><span>Camera device</span></label>
      <select id="vigil-camera-device" value={known ? choice.deviceId : ''} onFocus={camera.refresh} onChange={(event) => {
        const picked = resolveSelectableChoice(cameras, 'videoinput', event.target.value);
        if (picked) camera.choose(picked);
      }}>
        <option value="">{!known && cleanChoiceLabel ? `${cleanChoiceLabel} (by name)` : AUTOMATIC_CAMERA_WORDS}</option>
        {cameraOptions.map((option) => <option key={option.id} value={option.id} disabled={option.disabled}>{option.label}</option>)}
      </select>
    </div>
    <p className="operationsHint" data-line="camera-device-note">Automatic opens this Mac&apos;s own camera and skips a Continuity iPhone; choose the iPhone here to use it. Names show once the camera has been allowed. Saved in this browser.</p>
  </>;
}

/** Look's three option sections, after Frame and Mood color. */
export function LookOptions({ options, vigil }: { options: VigilOptions; vigil: ClipSession }) {
  return <>
    <SupportPortraitSection options={options} vigil={vigil} />
    <EffectSection options={options} />
    <CameraSection options={options} />
  </>;
}

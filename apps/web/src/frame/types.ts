import type { AvatarRequest } from '../portrait/avatarRequest';
import type { ReactNode } from 'react';
import type { MoodPalette, MouthReading, PluginReadings, ToolActivityKind } from '@voidfab/vulpine-voice-client/presentation';
import type { VoiceChrome } from '../voiceChrome';
import type { FaceSet } from '../portrait/faceFrames';
import type { VigilRig, VigilRigReport } from '../portrait/rig';
import type { AsciiUniforms } from '../effects/asciiShader';
import type { FrameStats } from '../effects/frameStats';
import type { VigilSession, TranscriptLine } from '../session/useVigilSession';

/**
 * A Vigil Frame owns the layout of one screen — where the two
 * portraits (if any) sit, where the controls go, how the conversation
 * reads, and where plugins ring. It reads the session; it never talks to the
 * gateway except through the session's own actions.
 */
export const VIGIL_FRAME_IDS = ['eros', 'minimal', 'restored'] as const;
export type VigilFrameId = (typeof VIGIL_FRAME_IDS)[number];

/** What a frame is laid out for. `auto` picks a frame that declares the device. */
export type VigilDevice = 'desk' | 'phone' | 'second-screen';

/** One portrait as a frame draws it: the art, the level that drives the mouth, and the phase it shows. */
export interface PortraitReading {
  set: FaceSet;
  name: string;
  level: number;
  /** The mouth from the played audio (support side); the level drives the mouth without it. */
  mouth?: MouthReading;
  /** The brain's tool outcome as a tint on the portrait (support side). */
  tool?: 'running' | 'success' | 'error' | null;
  /** Lit: this side holds the floor (support speaking or thinking, operator listening). */
  active: boolean;
  /** The presentation phase the face shows, plus error and tuning. */
  state: 'idle' | 'listening' | 'thinking' | 'speaking' | 'asleep' | 'error' | 'tuning';
  /** The brain's tool activity (toolActivity's reading), for a whole-body rig's state (support side). */
  activity?: ToolActivityKind | null;
  /** The clip the last routed `avatar_action` asked for (a clip rig draws it; faces ignore it). */
  avatar?: AvatarRequest | null;
  /** The rig this portrait draws; absent is today's portrait faces. */
  rig?: VigilRig;
  /** An effects pass over the art (default off; off under reduced motion). */
  effect?: PortraitEffect;
  /** A live camera in place of the art (the operator side, the You position); the effect reads it. */
  feed?: PortraitFeed;
  /** Told what the rig draws (kind, manifest, state, decode path and time) for the Admin's rig row (support side). */
  onRig?: (report: VigilRigReport) => void;
}

/** A live video stream a portrait shows instead of its art; each portrait mounts its own `<video>` on it. */
export interface PortraitFeed {
  stream: MediaStream;
  /** Mirror horizontally (a selfie camera); default true. */
  mirror?: boolean;
}

/** The portrait's effects pass — today the ASCII pass, its uniforms a plain object. */
export interface PortraitEffect {
  kind: 'ascii';
  uniforms?: Partial<AsciiUniforms>;
  /** The pass's own meter, once a second. */
  onStats?: (stats: FrameStats) => void;
  /** Decode a clip rig's frames for the pass at the cell's scale (absent: the decoder's default, on). */
  composeAtScale?: boolean;
}

export type ParticipantParty = 'assistant' | 'user';
export type ParticipantVisibility = Readonly<Record<ParticipantParty, boolean>>;
export type WorkspaceMode = 'screen' | 'plate';

/** Frontend-only presentation controls; session and media actions retain their existing authorities. */
export interface WorkspaceControls {
  panels: ParticipantVisibility;
  setPanelVisible: (party: ParticipantParty, visible: boolean) => void;
  mode: WorkspaceMode;
  setMode: (mode: WorkspaceMode) => void;
  avatarEnabled: boolean;
  profiles: Record<ParticipantParty, ReactNode>;
}

export interface VigilFrameProps {
  session: VigilSession;
  chrome: VoiceChrome;
  support: PortraitReading;
  operator: PortraitReading;
  frequency: string;
  /** Dialogue only (no system lines), oldest first. */
  dialogLines: TranscriptLine[];
  systemNotice: string;
  plugins: PluginReadings;
  mood: { name: string; palette: MoodPalette };
  tick: number;
  reducedMotion: boolean;
  openMemory: () => void;
  openOperations: () => void;
  copyTranscript: () => void;
  openTranscript: () => void;
  /** Operations on its Voice tab (the Transceiver's error ticker); absent, the tap opens the transcript. */
  openVoice?: () => void;
  /**
   * The render panel, handed to a frame whose panel home is inline (`rail`: it draws the panel in
   * its own layout); absent when no panel is showing or the frame's home floats it.
   */
  panel?: ReactNode;
  /** Optional so legacy frames and scripted fixtures remain independent of the workspace's local preferences. */
  workspace?: WorkspaceControls;
}

/**
 * Where a frame keeps the render panel. The floating homes are places on the screen the frame leaves
 * clear (no control and no portrait under them); `rail` is inline, the frame draws the panel in its own layout.
 * - `center`: under the middle of the screen, between the keys and the subtitles (Restored at the desk)
 * - `mid-sheet`: a phone's middle, under the frequency and clear of the bottom keys (Restored on a phone)
 * - `rail`: inline, in the frame's own layout (Eros's and Minimal's conversation)
 * the other six homes left with the frames that used them.
 */
export const PANEL_HOMES = ['center', 'mid-sheet', 'rail'] as const;
export type PanelHome = (typeof PANEL_HOMES)[number];

export interface VigilFrameDefinition {
  id: VigilFrameId;
  label: string;
  tagline: string;
  fits: readonly VigilDevice[];
  /** Portraitless frames opt out of scene work; absent keeps the existing portrait frames unchanged. */
  portraits?: boolean;
  /** The panel's home at a desk (and a second screen) and on a portrait phone. */
  panelHome: { desk: PanelHome; phone: PanelHome };
  render(props: VigilFrameProps): ReactNode;
}

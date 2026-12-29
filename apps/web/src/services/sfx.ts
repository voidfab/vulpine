// Vigil's interface sounds: none ship. A WAV named `se01_radio_select.wav` under assets/sfx (or assets/sfx/preferred,
// which wins) plays for the sound it names; a `codec_*` file plays as its `vigil_*` sound. With no files every play()
// is a silent no-op. Only the names the page plays are globbed, so a build never carries a whole folder of others.
const sfxModules = import.meta.glob<string>(
  '../../../../assets/sfx/*_{codec_call,codec_tune,codec_noise,radio_receive,radio_select,radio_cancel,radio_cursor,radio_window_open,radio_window_close,alert,cursor,item_select}.wav',
  { eager: true, import: 'default' },
);
const preferredSfxModules = import.meta.glob<string>(
  '../../../../assets/sfx/preferred/*_{codec_call,codec_tune,codec_noise,radio_receive,radio_select,radio_cancel,radio_cursor,radio_window_open,radio_window_close,alert,cursor,item_select}.wav',
  { eager: true, import: 'default' },
);

export type SfxName =
  | 'vigil_call'
  | 'vigil_tune'
  | 'vigil_noise'
  | 'radio_receive'
  | 'radio_select'
  | 'radio_cancel'
  | 'radio_cursor'
  | 'radio_window_open'
  | 'radio_window_close'
  | 'alert'
  | 'cursor'
  | 'item_select';

const TARGET_PEAK = 0.4;
const MAX_NORMALIZE_GAIN = 10;

class SfxPlayer {
  private ctx?: AudioContext;
  private urls = new Map<string, string>();
  private buffers = new Map<string, AudioBuffer>();
  private pending = new Map<string, Promise<AudioBuffer | undefined>>();
  private gains = new Map<string, number>();
  private active = new Map<string, AudioBufferSourceNode>();
  private playGen = new Map<string, number>();

  constructor() {
    // The preferred folder overrides name by name.
    for (const modules of [sfxModules, preferredSfxModules]) {
      for (const [modulePath, url] of Object.entries(modules)) {
        const m = modulePath.match(/se\d+_(.+?)(?:-[A-Za-z0-9_-]+)?\.wav$/);
        if (m) this.urls.set(m[1].replace(/^codec_/, 'vigil_'), url);
      }
    }
  }

  get available(): boolean {
    return this.urls.size > 0;
  }

  /** Must be called from a user gesture before the first play() on mobile. */
  unlock() {
    if (!this.urls.size || typeof AudioContext !== 'function') return;
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext();
      } catch {
        // REASON: restricted or exhausted AudioContext degrades silently to no SFX
        return;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {
        // REASON: autoplay-blocked AudioContext.resume() degrades silently until the next user gesture.
      });
    }
  }

  private buffer(name: string): Promise<AudioBuffer | undefined> {
    if (!this.ctx) return Promise.resolve(undefined);
    const cached = this.buffers.get(name);
    if (cached) return Promise.resolve(cached);
    const inFlight = this.pending.get(name);
    if (inFlight) return inFlight;
    const url = this.urls.get(name);
    if (!url) return Promise.resolve(undefined);
    const ctx = this.ctx;
    const load = async (): Promise<AudioBuffer | undefined> => {
      try {
        const res = await fetch(url);
        if (!res.ok) return undefined;
        const buf = await ctx.decodeAudioData(await res.arrayBuffer());
        let peak = 0;
        for (let ch = 0; ch < buf.numberOfChannels; ch += 1) {
          const data = buf.getChannelData(ch);
          for (let i = 0; i < data.length; i += 1) {
            const v = Math.abs(data[i]);
            if (Number.isFinite(v) && v > peak) peak = v;
          }
        }
        this.gains.set(name, peak > 0 && Number.isFinite(peak) ? Math.min(TARGET_PEAK / peak, MAX_NORMALIZE_GAIN) : 1);
        this.buffers.set(name, buf);
        return buf;
      } catch {
        // REASON: missing or undecodable SFX asset degrades silently to silence
        return undefined;
      }
    };
    const loading = load().finally(() => {
      if (this.pending.get(name) === loading) this.pending.delete(name);
    });
    this.pending.set(name, loading);
    return loading;
  }

  async play(name: SfxName, opts: { gain?: number; loop?: boolean } = {}) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const gen = (this.playGen.get(name) ?? 0) + 1;
    this.playGen.set(name, gen);
    const buf = await this.buffer(name);
    if (!buf || this.playGen.get(name) !== gen || !this.ctx || this.ctx.state !== 'running') return;
    this.stopActive(name);
    try {
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = !!opts.loop;
      const gain = this.ctx.createGain();
      const optGain = typeof opts.gain === 'number' && Number.isFinite(opts.gain) ? Math.min(MAX_NORMALIZE_GAIN, Math.max(0, opts.gain)) : 1;
      gain.gain.value = (this.gains.get(name) ?? 1) * optGain;
      src.connect(gain).connect(this.ctx.destination);
      src.onended = () => {
        if (this.active.get(name) === src) this.active.delete(name);
      };
      src.start();
      this.active.set(name, src);
    } catch {
      // REASON: closed or detached AudioContext during play degrades silently to no SFX
    }
  }

  private stopActive(name: SfxName) {
    const src = this.active.get(name);
    if (src) {
      try { src.stop(); } catch { /* REASON: AudioBufferSourceNode throws if already stopped */ }
      this.active.delete(name);
    }
  }

  stop(name: SfxName) {
    this.playGen.set(name, (this.playGen.get(name) ?? 0) + 1);
    this.stopActive(name);
  }
}

export const sfx = new SfxPlayer();

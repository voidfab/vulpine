// The Vigil's browser STT controls — the loader is made
// once per page and asked only on the operator's click; a dictation records
// with MediaRecorder, decodes to 16 kHz mono and sends the words as a typed
// turn flagged `stt_source: "browser"` (the Client Core's sendBrowserDictation,
// which queues the words while the gateway is away and sends them on reconnect).
import { useCallback, useEffect, useRef, useState } from 'react';
import { BROWSER_DICTATION_QUEUE, BROWSER_STT_MODEL, createBrowserSttLoader, type BrowserDictationSend, type BrowserSttEngine, type BrowserSttLoaderState } from '@voidfab/vulpine-voice-client';
import { cleanDisplayText } from '../displaySanitize';

const loader = createBrowserSttLoader();

function extractObjectErrorMessage(error: object): string {
  try {
    if ('message' in error) {
      const msg = Reflect.get(error, 'message');
      if (typeof msg === 'string') return msg;
    }
  } catch {
    // REASON: Hostile error objects with throwing message/in getters must fall back cleanly.
  }
  return '';
}

function stringifyErrorFallback(error: unknown): string {
  try {
    const text = String(error);
    return text && text !== '[object Object]' ? text : '';
  } catch {
    // REASON: Hostile objects with throwing toString/Symbol.toPrimitive or null prototypes must fall back cleanly.
    return '';
  }
}

function readSafeErrorMessage(error: unknown, fallback: string): string {
  const raw = typeof error === 'string'
    ? error
    : typeof error === 'object' && error !== null
      ? extractObjectErrorMessage(error)
      : '';
  const cleaned = cleanDisplayText(raw || stringifyErrorFallback(error));
  return cleaned || fallback;
}

function detachRecorderHandlers(media: MediaRecorder): void {
  try { media.onstop = null; } catch { /* REASON: Hostile MediaRecorder.onstop setter must not abort teardown. */ }
  try { media.ondataavailable = null; } catch { /* REASON: Hostile MediaRecorder.ondataavailable setter must not abort teardown. */ }
  try { media.onerror = null; } catch { /* REASON: Hostile MediaRecorder.onerror setter must not abort teardown. */ }
}

function stopTrackSafely(track: unknown): void {
  if (!track || typeof track !== 'object') return;
  try {
    const stopFn: unknown = Reflect.get(track, 'stop');
    if (typeof stopFn === 'function') Reflect.apply(stopFn, track, []);
  } catch {
    // REASON: Individual MediaStreamTrack.stop() failures must not leak sibling tracks.
  }
}

function getStreamTracks(stream: MediaStream): unknown {
  try {
    const getTracks: unknown = Reflect.get(stream, 'getTracks');
    return typeof getTracks === 'function' ? Reflect.apply(getTracks, stream, []) : null;
  } catch {
    // REASON: Revoked or hostile MediaStream.getTracks() must not abort teardown.
    return null;
  }
}

function getIteratorNext(iterable: object): { iterator: object; nextFn: Function } | null {
  const iterFn: unknown = Reflect.get(iterable, Symbol.iterator);
  if (typeof iterFn !== 'function') return null;
  const iterator: unknown = Reflect.apply(iterFn, iterable, []);
  if (!iterator || typeof iterator !== 'object') return null;
  const nextFn: unknown = Reflect.get(iterator, 'next');
  return typeof nextFn === 'function' ? { iterator, nextFn } : null;
}

function readIteratorStep(iterator: object, nextFn: Function): { done: true } | { done: false; value: unknown } {
  const step: unknown = Reflect.apply(nextFn, iterator, []);
  if (!step || typeof step !== 'object' || Reflect.get(step, 'done')) return { done: true };
  return { done: false, value: Reflect.get(step, 'value') };
}

function stopStreamTracks(stream: MediaStream | null): void {
  const tracks = stream ? getStreamTracks(stream) : null;
  if (!tracks || typeof tracks !== 'object') return;
  try {
    const iter = getIteratorNext(tracks);
    if (!iter) return;
    for (let step = readIteratorStep(iter.iterator, iter.nextFn); !step.done; step = readIteratorStep(iter.iterator, iter.nextFn)) {
      stopTrackSafely(step.value);
    }
  } catch {
    // REASON: Hostile track iterators must not abort teardown.
  }
}

function closeAudioContext(context: AudioContext): void {
  let closeFn: unknown;
  try {
    closeFn = Reflect.get(context, 'close');
  } catch {
    // REASON: Hostile AudioContext.close getter must not override decode results or errors.
    return;
  }
  if (typeof closeFn !== 'function') return;
  try {
    void Promise.resolve(Reflect.apply(closeFn, context, [])).catch(() => {
      // REASON: AudioContext.close() may reject if already closed during teardown.
    });
  } catch {
    // REASON: Synchronous AudioContext.close() throw must not override decode results or errors.
  }
}

async function decodeTo16k(blob: Blob): Promise<Float32Array> {
  const AudioCtx = globalThis.AudioContext;
  if (typeof AudioCtx !== 'function') {
    throw new Error('Audio decoding is unavailable in this browser context.');
  }
  const context = new AudioCtx({ sampleRate: BROWSER_STT_MODEL.sampleRateHz });
  try {
    const audio = await context.decodeAudioData(await blob.arrayBuffer());
    return audio.getChannelData(0).slice();
  } finally {
    closeAudioContext(context);
  }
}

type BrowserSttLoaderLike = Pick<ReturnType<typeof createBrowserSttLoader>, 'state' | 'load'>;

interface SttSessionState {
  engine: BrowserSttEngine | null;
  recorder: MediaRecorder | null;
  activeStream: MediaStream | null;
  starting: boolean;
  startGen: number;
  loading: boolean;
  loadGen: number;
  stopping: boolean;
  lifecycleGen: number;
  mounted: boolean;
}

function readRecorderState(media: MediaRecorder): RecordingState {
  try {
    return media.state;
  } catch {
    // REASON: Unreadable MediaRecorder.state fails closed to inactive teardown.
    return 'inactive';
  }
}

function readBlobChunk(event: BlobEvent): Blob | null {
  try {
    const data = event?.data;
    return data && typeof data.size === 'number' && data.size > 0 ? data : null;
  } catch {
    // REASON: Hostile BlobEvent.data or Blob.size getters must not abort recording.
    return null;
  }
}

function readRecorderMimeType(media: MediaRecorder): string {
  try {
    const rawMime = media.mimeType;
    return typeof rawMime === 'string' ? rawMime : '';
  } catch {
    // REASON: Hostile MediaRecorder.mimeType getter falls back to untyped Blob.
    return '';
  }
}

function buildRecordedBlob(media: MediaRecorder, chunks: Blob[]): { ok: true; blob: Blob } | { ok: false; message: string } {
  const mimeType = readRecorderMimeType(media);
  try {
    return { ok: true, blob: mimeType ? new Blob(chunks, { type: mimeType }) : new Blob(chunks) };
  } catch (error) {
    return { ok: false, message: readSafeErrorMessage(error, 'unable to package audio.') };
  }
}

function requestMicrophone(): { ok: true; promise: Promise<MediaStream> } | { ok: false; message: string } {
  try {
    const mediaDevices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
    if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
      throw new Error('Microphone capture is unavailable in this browser context.');
    }
    return { ok: true, promise: mediaDevices.getUserMedia({ audio: true }) };
  } catch (error) {
    return { ok: false, message: readSafeErrorMessage(error, 'microphone unavailable.') };
  }
}

function createRecorderSafe(stream: MediaStream): { ok: true; media: MediaRecorder } | { ok: false; message: string } {
  try {
    return { ok: true, media: new MediaRecorder(stream) };
  } catch (error) {
    return { ok: false, message: readSafeErrorMessage(error, 'unable to initialize recorder.') };
  }
}

function teardownActiveRecorder(active: MediaRecorder | null, stream: MediaStream | null): void {
  try {
    if (active) {
      detachRecorderHandlers(active);
      try {
        if (active.state !== 'inactive') active.stop();
      } catch {
        // REASON: MediaRecorder.stop() throws if already inactive during unmount teardown.
      }
    }
  } finally {
    stopStreamTracks(stream);
  }
}

function isLiveGeneration(session: SttSessionState, gen: number): boolean {
  return session.mounted && session.lifecycleGen === gen;
}

function clearStartIfGen(session: SttSessionState, gen: number): void {
  if (session.startGen === gen) {
    session.starting = false;
    session.startGen = 0;
  }
}

function clearActiveStream(session: SttSessionState): void {
  const stream = session.activeStream;
  session.activeStream = null;
  stopStreamTracks(stream);
}

function dispatchTranscribedText(
  text: string,
  send: (text: string) => BrowserDictationSend,
  emitNote: (message: string) => void,
): void {
  if (!text) {
    emitNote('Browser STT heard nothing.');
    return;
  }
  const sent = send(text);
  if (sent === 'queued') {
    emitNote(`Gateway is away; the dictation is queued (up to ${BROWSER_DICTATION_QUEUE.maxLines} lines) and sent on reconnect.`);
  } else if (sent === 'refused') {
    emitNote('Gateway is not connected; the dictation was not sent.');
  }
}

function stopActiveRecording(
  session: SttSessionState,
  active: MediaRecorder,
  setRecording: (value: boolean) => void,
  emitNote: (message: string) => void,
): void {
  if (session.stopping) return;
  if (readRecorderState(active) === 'inactive') {
    detachRecorderHandlers(active);
    session.recorder = null;
    clearActiveStream(session);
    setRecording(false);
    return;
  }
  session.stopping = true;
  try {
    active.stop();
  } catch (error) {
    session.stopping = false;
    detachRecorderHandlers(active);
    if (session.recorder === active) session.recorder = null;
    clearActiveStream(session);
    if (session.mounted) {
      setRecording(false);
      emitNote(`Browser STT failed: ${readSafeErrorMessage(error, 'recorder stop failed.')}`);
    }
  }
}

function transcribeRecordedAudio(
  session: SttSessionState,
  gen: number,
  media: MediaRecorder,
  chunks: Blob[],
  send: (text: string) => BrowserDictationSend,
  emitNote: (message: string) => void,
): void {
  const ready = session.engine;
  if (!ready) return;
  const packaged = buildRecordedBlob(media, chunks);
  if (!packaged.ok) {
    emitNote(`Browser STT failed: ${packaged.message}`);
    return;
  }
  void decodeTo16k(packaged.blob)
    .then((pcm) => ready.transcribe(pcm))
    .then((text) => {
      if (isLiveGeneration(session, gen)) dispatchTranscribedText(text, send, emitNote);
    })
    .catch((error) => {
      if (isLiveGeneration(session, gen)) {
        emitNote(`Browser STT failed: ${readSafeErrorMessage(error, 'audio transcription failed.')}`);
      }
    });
}

function startRecorderForStream(
  session: SttSessionState,
  gen: number,
  stream: MediaStream,
  setRecording: (value: boolean) => void,
  send: (text: string) => BrowserDictationSend,
  emitNote: (message: string) => void,
): void {
  if (!isLiveGeneration(session, gen) || session.recorder !== null) {
    stopStreamTracks(stream);
    return;
  }
  const created = createRecorderSafe(stream);
  if (!created.ok) {
    stopStreamTracks(stream);
    emitNote(`Browser STT mic failed: ${created.message}`);
    return;
  }
  const media = created.media;
  const chunks: Blob[] = [];
  let settled = false;
  const releaseRecorder = () => {
    detachRecorderHandlers(media);
    if (session.recorder === media) {
      session.recorder = null;
      session.stopping = false;
    }
    if (session.activeStream === stream) session.activeStream = null;
    stopStreamTracks(stream);
  };
  session.activeStream = stream;
  session.recorder = media;
  session.stopping = false;
  try {
    media.ondataavailable = (event) => {
      const chunk = readBlobChunk(event);
      if (chunk) chunks.push(chunk);
    };
    media.onerror = () => {
      if (settled) return;
      settled = true;
      releaseRecorder();
      if (!isLiveGeneration(session, gen)) return;
      if (session.recorder === null) setRecording(false);
      emitNote('Browser STT mic failed: recorder error.');
    };
    media.onstop = () => {
      if (settled) return;
      settled = true;
      releaseRecorder();
      if (!isLiveGeneration(session, gen)) return;
      if (session.recorder === null) setRecording(false);
      transcribeRecordedAudio(session, gen, media, chunks, send, emitNote);
    };
    media.start();
  } catch (error) {
    settled = true;
    releaseRecorder();
    emitNote(`Browser STT mic failed: ${readSafeErrorMessage(error, 'unable to start recorder.')}`);
    return;
  }
  if (isLiveGeneration(session, gen) && session.recorder === media) setRecording(true);
}

export function useBrowserStt(
  send: (text: string) => BrowserDictationSend,
  note: (text: string) => void,
  sttLoader: BrowserSttLoaderLike = loader,
) {
  const [state, setState] = useState<BrowserSttLoaderState>(sttLoader.state);
  const [device, setDevice] = useState<BrowserSttEngine['device'] | null>(null);
  const [recording, setRecording] = useState(false);
  const sessionRef = useRef<SttSessionState>({
    engine: null,
    recorder: null,
    activeStream: null,
    starting: false,
    startGen: 0,
    loading: false,
    loadGen: 0,
    stopping: false,
    lifecycleGen: 0,
    mounted: true,
  });

  const loaderRef = useRef(sttLoader);
  useEffect(() => {
    if (loaderRef.current === sttLoader) return;
    loaderRef.current = sttLoader;
    const session = sessionRef.current;
    session.engine = null;
    session.loading = false;
    session.loadGen += 1;
    setDevice(null);
    setState(sttLoader.state);
  }, [sttLoader]);

  const emitNote = useCallback((message: string) => {
    const cleaned = cleanDisplayText(message);
    if (cleaned) note(cleaned);
  }, [note]);

  useEffect(() => {
    const session = sessionRef.current;
    session.mounted = true;
    session.lifecycleGen += 1;
    return () => {
      session.mounted = false;
      session.lifecycleGen += 1;
      session.starting = false;
      session.startGen = 0;
      session.loading = false;
      session.loadGen += 1;
      session.stopping = false;
      const active = session.recorder;
      session.recorder = null;
      const stream = session.activeStream;
      session.activeStream = null;
      teardownActiveRecorder(active, stream);
    };
  }, []);

  const enable = useCallback(() => {
    const session = sessionRef.current;
    if (!session.mounted || session.loading) return;
    const gen = session.lifecycleGen;
    const loadGen = session.loadGen + 1;
    session.loadGen = loadGen;
    session.loading = true;
    setState('loading');
    Promise.resolve().then(() => sttLoader.load()).then(
      (ready) => {
        if (session.loadGen === loadGen) session.loading = false;
        if (!isLiveGeneration(session, gen) || session.loadGen !== loadGen) return;
        session.engine = ready;
        setDevice(ready.device);
        setState('ready');
      },
      (error) => {
        if (session.loadGen === loadGen) session.loading = false;
        if (!isLiveGeneration(session, gen) || session.loadGen !== loadGen) return;
        setState('failed');
        emitNote(`Browser STT failed to load: ${readSafeErrorMessage(error, 'unable to load speech model.')}`);
      },
    );
  }, [emitNote, sttLoader]);

  const dictate = useCallback(() => {
    const session = sessionRef.current;
    if (!session.mounted) return;
    if (session.recorder) {
      stopActiveRecording(session, session.recorder, setRecording, emitNote);
      return;
    }
    if (session.starting) return;
    const gen = session.lifecycleGen;
    session.starting = true;
    session.startGen = gen;
    const mic = requestMicrophone();
    if (!mic.ok) {
      clearStartIfGen(session, gen);
      if (isLiveGeneration(session, gen)) emitNote(`Browser STT mic refused: ${mic.message}`);
      return;
    }
    void Promise.resolve(mic.promise).then(
      (stream) => {
        clearStartIfGen(session, gen);
        startRecorderForStream(session, gen, stream, setRecording, send, emitNote);
      },
      (error) => {
        clearStartIfGen(session, gen);
        if (isLiveGeneration(session, gen)) {
          emitNote(`Browser STT mic refused: ${readSafeErrorMessage(error, 'microphone access denied.')}`);
        }
      },
    );
  }, [send, emitNote]);

  return { state, device, recording, enable, dictate };
}

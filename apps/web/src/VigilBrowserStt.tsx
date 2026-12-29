import { BROWSER_STT_MODEL, type BrowserSttLoaderState, type BrowserSttOffer } from '@voidfab/vulpine-voice-client';
import { cleanDisplayText } from './displaySanitize';

const MODEL_NAME = cleanDisplayText(BROWSER_STT_MODEL.id.split('/').pop() ?? BROWSER_STT_MODEL.id) || 'browser-stt';

/** The browser STT fallback on every frame. It shows only while
 * the gateway's recognizer is lost and the session stays (the Client Core's
 * offer); the model is fetched on the operator's click, its size said first.
 * Once loaded, the "browser STT" badge and one Dictate control: the words go
 * out as a typed turn flagged `stt_source: "browser"`. */
export function VigilBrowserStt({
  offer,
  loader,
  device,
  recording,
  onEnable,
  onDictate,
}: {
  offer: BrowserSttOffer;
  loader: BrowserSttLoaderState;
  device?: 'webgpu' | 'wasm' | null;
  recording: boolean;
  onEnable: () => void;
  onDictate: () => void;
}) {
  if (!offer.offered) return null;
  if (loader !== 'ready') {
    return (
      <div data-chrome="browser-stt-offer" className="vigilBrowserStt" role="group" aria-label="Browser speech recognition">
        <button type="button" onClick={onEnable} disabled={loader === 'loading'}>
          {loader === 'loading' ? 'Downloading…' : loader === 'failed' ? 'Retry browser STT' : 'Use browser STT'}
        </button>
        <span className="vigilBrowserSttNote">
          Dictation in this browser ({MODEL_NAME}, about {BROWSER_STT_MODEL.approxMegabytes} MB, downloaded on click).
        </span>
      </div>
    );
  }
  const safeDevice = typeof device === 'string' ? cleanDisplayText(device) : '';
  return (
    <div data-chrome="browser-stt" className="vigilBrowserStt" role="group" aria-label="Browser speech recognition">
      <span data-chrome="browser-stt-badge" className="vigilBrowserSttBadge" title={safeDevice ? `${MODEL_NAME} on ${safeDevice}` : MODEL_NAME}>
        browser STT
      </span>
      <button type="button" data-chrome="browser-stt-dictate" aria-pressed={recording} onClick={onDictate}>
        {recording ? 'Send dictation' : 'Dictate'}
      </button>
    </div>
  );
}

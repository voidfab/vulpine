import type { CameraState } from './useCamera';

/**
 * The camera-on indicator in Vigil's chrome. Look → Camera starts the camera
 * only on a click (useCamera.ts); while it starts or runs, this badge says so over every frame and stops it on a
 * press. The browser's own indicator still shows; the frames stay in the page (a `<video>` and the ASCII pass's
 * texture), never recorded or sent.
 */
export function cameraOnWords(state: CameraState): string | null {
  if (state === 'live') return 'Camera on';
  if (state === 'starting') return 'Camera starting';
  return null;
}

export function CameraOnBadge({ state, onStop }: { state: CameraState; onStop(): void }) {
  const words = cameraOnWords(state);
  if (!words) return null;
  return (
    <button type="button" className="cameraOnBadge" data-camera-on={state} aria-label={`${words}: stop the camera`} title="Your camera is on in this page: press to stop it" onClick={onStop}>
      <span className="cameraOnDot" aria-hidden="true">●</span> {words}
    </button>
  );
}

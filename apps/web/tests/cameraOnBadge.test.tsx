import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { CameraOnBadge, cameraOnWords } from '../src/effects/CameraOnBadge';


const noop = () => {};

describe('the camera-on indicator', () => {
  test('it speaks only while the camera starts or runs', () => {
    expect(cameraOnWords('live')).toBe('Camera on');
    expect(cameraOnWords('starting')).toBe('Camera starting');
    for (const state of ['off', 'denied', 'no-device', 'phone-only', 'unsupported', 'error'] as const) {
      expect(cameraOnWords(state)).toBeNull();
    }
  });

  test('the badge is a labelled stop button, and nothing when off', () => {
    const live = renderToStaticMarkup(<CameraOnBadge state="live" onStop={noop} />);
    expect(live).toContain('data-camera-on="live"');
    expect(live).toContain('Camera on');
    expect(live).toContain('aria-label="Camera on: stop the camera"');
    expect(live).toContain('<button');
    expect(renderToStaticMarkup(<CameraOnBadge state="off" onStop={noop} />)).toBe('');
    expect(renderToStaticMarkup(<CameraOnBadge state="denied" onStop={noop} />)).toBe('');
  });
});

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { useEffect } from 'react';
import { CAMERA_CHOICE_STORAGE_KEY, cameraConstraints, type CameraDevice } from '../src/effects/cameraChoice';
import { useCamera, type CameraStream } from '../src/effects/useCamera';
import { AUTOMATIC_CAMERA_WORDS, LookOptions } from '../src/operations/sections/LookOptions';
import { readVigilSettings } from '../src/settings';
import type { VigilOptions } from '../src/operations/vigilOptions';
import { installDom, waitFor, type Dom } from './dom/harness';

const ORIGIN = 'http://127.0.0.1:5173';
const noop = () => {};
const FACETIME: CameraDevice = { deviceId: 'facetime-id', label: 'FaceTime HD Camera', kind: 'videoinput' };
const IPHONE: CameraDevice = { deviceId: 'iphone-id', label: "Someone's iPhone Camera", kind: 'videoinput' };

function options(camera: Partial<VigilOptions['camera']> = {}): VigilOptions {
  return {
    settings: readVigilSettings({ env: {}, search: '', origin: ORIGIN, storage: null }), update: noop, portraitStatus: '', supportRig: undefined,
    rigNames: [], roamNow: false, setRoamNow: noop, supportEffect: null, effectStats: null, operatorFeed: {}, lastRig: null, reportRig: noop,
    caption: '', applyObserve: noop, clipRoute: false, setClipRoute: noop,
    camera: { state: 'off', word: 'off', start: noop, stop: noop, choice: { deviceId: '', deviceLabel: '' }, cameras: [], choose: noop, refresh: noop, ...camera },
  };
}

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

describe('Look → Camera → Camera device', () => {
  test('automatic first, every camera listed, a phone named as one', () => {
    const html = renderToStaticMarkup(<LookOptions options={options({ cameras: [IPHONE, FACETIME] })} vigil={{ requestAvatar: noop }} />);
    expect(html).toContain('id="vigil-camera-device"');
    const words = text(html);
    expect(words).toContain('Camera device');
    expect(words).toContain(AUTOMATIC_CAMERA_WORDS);
    expect(words).toContain("Someone's iPhone Camera (iPhone, Continuity)");
    expect(words).toContain('FaceTime HD Camera');
    expect(words).toContain('skips a Continuity iPhone');
  });

  test('a saved pick the browser does not list yet reads as kept by name', () => {
    const html = renderToStaticMarkup(<LookOptions options={options({ choice: { deviceId: 'old', deviceLabel: 'Logitech BRIO' } })} vigil={{ requestAvatar: noop }} />);
    expect(text(html)).toContain('Logitech BRIO (by name)');
  });

  test('only a phone: the state line says how to use it', () => {
    const html = renderToStaticMarkup(<LookOptions options={options({ state: 'phone-only', word: 'only an iPhone camera here: choose it under Camera device to use it' })} vigil={{ requestAvatar: noop }} />);
    expect(html).toContain('data-state="phone-only"');
  });
});

describe('the camera hook in a page', () => {
  let dom: Dom;
  const opened: MediaStreamConstraints[] = [];
  const stopped: string[] = [];
  beforeAll(async () => {
    dom = await installDom(`${ORIGIN}/`);
    const cameras = [IPHONE, FACETIME];
    const mediaDevices = {
      enumerateDevices: () => Promise.resolve(cameras),
      getUserMedia: (constraints: MediaStreamConstraints) => {
        opened.push(constraints);
        const id = (/* SAFETY: test fixture narrows runtime value to asserted type */ constraints.video as { deviceId?: { exact: string } }).deviceId?.exact ?? IPHONE.deviceId;
        const track = { label: cameras.find((c) => c.deviceId === id)!.label, stop: () => stopped.push(id), getSettings: () => ({ deviceId: id }) };
        const stream: CameraStream = { getTracks: () => [track], getVideoTracks: () => [track] };
        return Promise.resolve(stream);
      },
      addEventListener: noop,
      removeEventListener: noop,
    };
    Object.defineProperty(dom.window.navigator, 'mediaDevices', { configurable: true, value: mediaDevices });
  });
  afterAll(async () => { await dom.uninstall(); });

  test('the menu lists the cameras; a start opens the Mac\'s camera; a pick is saved and reopens the live camera', async () => {
    let camera: ReturnType<typeof useCamera> | null = null;
    function Probe() {
      const live = useCamera(noop);
      useEffect(() => { camera = live; });
      return null;
    }
    const mounted = await dom.render(<Probe />);
    await waitFor(() => (camera?.cameras.length ?? 0) === 2, 2000, 'the listing');
    expect(opened).toEqual([]);
    camera!.start();
    await waitFor(() => camera?.state === 'live', 2000, 'live');
    expect(opened).toEqual([cameraConstraints(FACETIME.deviceId)]);
    camera!.choose({ deviceId: IPHONE.deviceId, deviceLabel: IPHONE.label });
    await waitFor(() => opened.length === 2 && camera?.state === 'live', 2000, 'the reopen');
    expect(opened[1]).toEqual(cameraConstraints(IPHONE.deviceId));
    expect(stopped).toEqual([FACETIME.deviceId]);
    expect(JSON.parse(dom.window.localStorage.getItem(CAMERA_CHOICE_STORAGE_KEY)!)).toEqual({ deviceId: IPHONE.deviceId, deviceLabel: IPHONE.label });
    mounted.unmount();
    expect(stopped).toEqual([FACETIME.deviceId, IPHONE.deviceId]);
  });
});

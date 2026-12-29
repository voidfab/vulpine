import { describe, expect, test } from 'bun:test';
import { rigReportControl } from '@voidfab/vulpine-voice-client/presentation';
import { clipDraw } from '../src/portrait/ClipPortrait';
import { rigReport, rigReportWire, type VigilRig } from '../src/portrait/rig';

const fox: VigilRig = { kind: 'clip', manifest: { version: 1, id: 'vulpi v4', neutral: '', mouths: [] }, baseUrl: '/fox' };

describe('the rig report memory', () => {
  test('clipDraw carries the held bytes and the scale only while frames are drawn', () => {
    const frames = { kind: 'snapshots' as const, decodeMs: 1774.2, heldBytes: 4_900_000, scale: 0.25 };
    expect(clipDraw('thinking', false, frames)).toEqual({ state: 'thinking', decode: 'snapshots', decodeMs: 1774, heldBytes: 4_900_000, scale: 0.25 });
    expect(clipDraw('thinking', true, frames)).toEqual({ state: 'thinking', decode: 'still', decodeMs: null });
    expect(clipDraw('thinking', false, null, true)).toEqual({ state: 'thinking', decode: 'img_under_pass', decodeMs: null });
    expect(clipDraw('thinking', false, { kind: 'image-decoder', decodeMs: 40, heldBytes: 0, scale: 0.5 })).toEqual({ state: 'thinking', decode: 'image-decoder', decodeMs: 40 });
  });

  test('the report and its wire carry the bytes and the scale in percent', () => {
    const draw = clipDraw('thinking', false, { kind: 'snapshots', decodeMs: 913, heldBytes: 19_700_000, scale: 0.5 });
    const report = rigReport(fox, draw.state, draw);
    expect(report).toEqual({ manifestId: 'vulpi v4', kind: 'clip', state: 'thinking', decode: 'snapshots', decodeMs: 913, heldBytes: 19_700_000, scale: 0.5 });
    expect(rigReportControl(rigReportWire(report))).toEqual({
      type: 'rig_report', kind: 'clip', manifest_id: 'vulpi v4', state: 'thinking', decode: 'snapshots', decode_ms: 913, held_bytes: 19_700_000, scale_pct: 50,
    });
    const img = rigReport(fox, 'idle', clipDraw('idle', false, null));
    expect(rigReportControl(rigReportWire(img))).toEqual({ type: 'rig_report', kind: 'clip', manifest_id: 'vulpi v4', state: 'idle', decode: 'img' });
  });
});

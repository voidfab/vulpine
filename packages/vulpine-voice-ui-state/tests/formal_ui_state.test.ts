import { describe, expect, test } from 'bun:test';
import {
  WRITE_IDLE,
  heatmapModel,
  initialWireNotices,
  isWireNoticeError,
  nextWriteStep,
  readEndedFromError,
  reduceWireNotices,
  sttFaultBanner,
  sttFaultFrom,
  templateSvgOk,
  wireErrorCode,
} from '../src/index';
import { hasUnsafeControl } from '../src/sanitizeText';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function untrusted<T>(value: unknown): T {
  return value as T;
}

describe('formal vulpine-voice-ui-state invariants', () => {
  test('heatmapModel rejects empty axes so zero-column CSS never leaks', () => {
    expect(() => heatmapModel({ x_labels: [], y_labels: [], cells: [] })).toThrow();
    expect(() => heatmapModel({ x_labels: ['a'], y_labels: [], cells: [] })).toThrow();
    expect(() => heatmapModel({ x_labels: [], y_labels: ['r'], cells: [[]] })).toThrow();
  });

  test('wireNotices sanitizes skin and survives null-prototype / Symbol payloads across 300 mulberry32 trials', () => {
    const rng = mulberry32(0x4656_9921);
    const hostileValues: unknown[] = [
      Object.create(null),
      Symbol('hostile'),
      null,
      undefined,
      123,
      '\u001b[31mred\u001b[0m\u202e\u009d0;title\u0007skin',
      '\u001bPdcs\u001b\\client',
    ];
    let state = initialWireNotices;
    for (let i = 0; i < 300; i += 1) {
      const raw = hostileValues[Math.floor(rng() * hostileValues.length)];
      const fault = sttFaultFrom({ reason: untrusted(raw), recoverable: false }, i);
      const banner = sttFaultBanner(fault, untrusted(raw));
      expect(hasUnsafeControl(banner)).toBe(false);
      expect(wireErrorCode({ message: raw })).toBeNull();
      expect(readEndedFromError({ message: raw }, i)).toBeNull();
      expect(typeof isWireNoticeError({ message: raw })).toBe('boolean');
      state = reduceWireNotices(state, untrusted({ type: 'tool_receipt', tool: raw, ok: false }), i);
      state = reduceWireNotices(state, untrusted({ type: 'read_requested', requestId: raw }), i);
    }
  });

  test('writeConfirm ignores null/malformed plan and receipt without throwing', () => {
    expect(nextWriteStep(WRITE_IDLE, { kind: 'ask', plan: untrusted(null) })).toBe(WRITE_IDLE);
    const asking = nextWriteStep(WRITE_IDLE, {
      kind: 'ask',
      plan: { id: 'p1', title: 'T', words: 'W', confirmLabel: 'Go' },
    });
    const sending = nextWriteStep(asking, { kind: 'confirm' });
    expect(nextWriteStep(sending, { kind: 'settle', receipt: untrusted(null) })).toBe(sending);
  });

  test('templateSvgOk blocks xml-stylesheet, link, handler, listener, tref, srcdoc, formaction', () => {
    const payloads = [
      '<?xml version="1.0"?><?xml-stylesheet type="text/xsl" href="#x"?><svg></svg>',
      '<svg><link rel="stylesheet"/></svg>',
      '<svg><handler type="text/ecmascript">1</handler></svg>',
      '<svg><listener event="load"/></svg>',
      '<svg><tref/></svg>',
      '<svg data-x="1" srcdoc="x"></svg>',
      '<svg formaction="#x"></svg>',
    ];
    for (const svg of payloads) {
      expect(templateSvgOk(svg)).toBe(false);
    }
  });
});

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  SESSION_ATTENTION_PRIORITY,
  SessionAttentionMark,
  mergeSessionAttention,
  needsAttention,
} from '../src/index';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '../src/attention.ts');

describe('mergeSessionAttention', () => {
  test('highest urgency wins; empty set is idle', () => {
    expect(mergeSessionAttention([])).toBe('idle');
    expect(mergeSessionAttention(['idle', 'working', 'listening'])).toBe('listening');
    expect(mergeSessionAttention(['speaking', 'error', 'done'])).toBe('error');
    expect(SESSION_ATTENTION_PRIORITY.error).toBe(7);
    expect(SESSION_ATTENTION_PRIORITY.idle).toBe(0);
  });

  test('approveQuestion is not needsInput; only approve needs attention', () => {
    expect(mergeSessionAttention(['needsInput', 'approveQuestion'])).toBe('approveQuestion');
    expect(needsAttention('approveQuestion')).toBe(true);
    expect(needsAttention('needsInput')).toBe(false);
    expect(needsAttention('error')).toBe(false);
  });
});

describe('SessionAttentionMark', () => {
  test('exposes attention and needs-attention as data', () => {
    const approve = renderToStaticMarkup(<SessionAttentionMark state="approveQuestion" />);
    expect(approve).toContain('data-chrome="session-attention"');
    expect(approve).toContain('data-attention="approveQuestion"');
    expect(approve).toContain('data-needs-attention="true"');
    const question = renderToStaticMarkup(<SessionAttentionMark state="needsInput" />);
    expect(question).toContain('data-needs-attention="false"');
  });
});

describe('attention source', () => {
  test('does not auto-approve', () => {
    const src = readFileSync(SRC, 'utf8');
    expect(src).not.toContain('autoApprove');
    expect(src).not.toContain('YOLO');
    expect(src).not.toContain('decision: allow');
  });
});

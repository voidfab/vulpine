import { describe, expect, test } from 'bun:test';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  initialWireNotices,
  readWireNotices,
  reduceWireNotices,
  type VoiceProgressNotice,
  type WritePlan,
} from '@voidfab/vulpine-voice-ui-state';

import {
  CaptionStrip,
  ConfirmationFrame,
  ContextBudgetBars,
  DiagnosticEntryRows,
  DictationInsertNotice,
  ReadingPositionLine,
  SttFaultBanner,
  VoiceProgressLine,
  WireNoticeLine,
  WriteConfirm,
  createWriteConfirmController,
  voiceProgressLabel,
  voiceProgressText,
  type WriteConfirmControl,
} from '../src/index';

const RAW_SNAKE_CODE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/;
// oxlint-disable-next-line no-control-regex
const UNSAFE_CTRL_RE = /[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/;

type ButtonProps = {
  children?: ReactNode;
  disabled?: boolean;
  onClick?: () => void;
  'data-action'?: string;
};

function findButtons(node: ReactNode): ReactElement<ButtonProps>[] {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(findButtons);
  if (!isValidElement<ButtonProps>(node)) return [];
  const own = node.type === 'button' ? [node] : [];
  return [...own, ...findButtons(node.props.children)];
}

describe('WireNotices VoiceProgressLine & aria-live polish', () => {
  test('renders all four VoiceProgressNotice kinds calmly with polite aria-live and zero snake_case', () => {
    const cases: readonly [VoiceProgressNotice, string, string][] = [
      [{ kind: 'provider_wait', subject: 'deepgram_stt', elapsedMs: 14_200 }, 'provider-wait', 'Provider wait status'],
      [{ kind: 'tool_progress', subject: 'pi_home_act', percent: 42.6, elapsedMs: 65_000 }, 'tool-progress', 'Tool progress status'],
      [{ kind: 'recovery', subject: 'speech_recognition', elapsedMs: 8_000 }, 'recovery', 'Recovery status'],
      [{ kind: 'quiet_hours', until: '07:00', detail: 'urgent_only' }, 'quiet-hours', 'Quiet hours status'],
    ];

    for (const [notice, token, label] of cases) {
      expect(voiceProgressLabel(notice.kind)).toBe(label);
      const text = voiceProgressText(notice);
      expect(text.length).toBeGreaterThan(0);
      expect(RAW_SNAKE_CODE.test(text)).toBe(false);
      expect(UNSAFE_CTRL_RE.test(text)).toBe(false);

      const html = renderToStaticMarkup(<VoiceProgressLine notice={notice} />);
      expect(html).toContain('data-chrome="voice-progress"');
      expect(html).toContain(`data-progress-kind="${token}"`);
      expect(html).toContain('role="status"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain('aria-atomic="true"');
      expect(html).toContain(`aria-label="${label}: `);
      expect(RAW_SNAKE_CODE.test(html)).toBe(false);
      expect(UNSAFE_CTRL_RE.test(html)).toBe(false);
    }
  });

  test('fails closed on invalid progress kind and sanitizes non-finite/hostile payloads', () => {
    expect(renderToStaticMarkup(<VoiceProgressLine notice={null} />)).toBe('');
    const hostileKind = 'toString' as VoiceProgressNotice['kind'];
    expect(renderToStaticMarkup(<VoiceProgressLine notice={{ kind: hostileKind, subject: 'x' }} />)).toBe('');

    const html = renderToStaticMarkup(
      <VoiceProgressLine
        notice={{
          kind: 'tool_progress',
          subject: '\x1b[31m\u200bhome_sync\u202e',
          percent: Number.NaN,
          elapsedMs: Number.POSITIVE_INFINITY,
          detail: 'waiting_for_hub\ufeff',
        }}
      />,
    );
    expect(html).toContain('Running home sync: waiting for hub.');
    expect(html).not.toContain('NaN');
    expect(html).not.toContain('Infinity');
    expect(RAW_SNAKE_CODE.test(html)).toBe(false);
    expect(UNSAFE_CTRL_RE.test(html)).toBe(false);
  });

  test('WireNoticeLine renders progress from WireNoticeReading when read/door are empty', () => {
    const state = reduceWireNotices(
      initialWireNotices,
      { type: 'provider_wait', subject: 'claude_brain', elapsedMs: 12_000 },
      100,
    );
    const reading = readWireNotices(state, 150);
    const wireHtml = renderToStaticMarkup(<WireNoticeLine reading={reading} />);
    expect(wireHtml).toContain('data-notice="progress"');
    expect(wireHtml).toContain('aria-live="polite"');
    expect(wireHtml).toContain('Waiting on claude brain (12s).');
    expect(RAW_SNAKE_CODE.test(wireHtml)).toBe(false);

    const progressHtml = renderToStaticMarkup(<VoiceProgressLine reading={reading} />);
    expect(progressHtml).toContain('Waiting on claude brain (12s).');
    expect(progressHtml).toContain('aria-live="polite"');
  });

  test('SttFaultBanner, ReadingPositionLine, and DictationInsertNotice sanitize text and guard non-finite counts', () => {
    const banner = renderToStaticMarkup(
      <SttFaultBanner reading={{ sttBanner: '\x1b[31m\u200bSpeech lost\u202e', micReason: null }} />,
    );
    expect(banner).toContain('role="alert"');
    expect(banner).toContain('aria-live="assertive"');
    expect(banner).toContain('Speech lost');
    expect(UNSAFE_CTRL_RE.test(banner)).toBe(false);

    const pos = renderToStaticMarkup(
      <ReadingPositionLine
        reading={{
          read: null,
          position: { line: '\u200bPart 1\x1b[0m', wordsRemaining: Number.NaN, state: 'reading\u202e' },
        }}
      />,
    );
    expect(pos).toContain('aria-live="polite"');
    expect(pos).toContain('data-words-remaining="0"');
    expect(pos).toContain('data-state="reading"');
    expect(UNSAFE_CTRL_RE.test(pos)).toBe(false);

    const insert = renderToStaticMarkup(
      <DictationInsertNotice outcome={{ refused: { reason: 'quiet_hours' } }} />,
    );
    expect(insert).toContain('aria-live="polite"');
    expect(insert).toContain('Not typed: quiet hours are active.');
  });
});

describe('WriteConfirm fail-closed planId matching & accessibility', () => {
  const planA: WritePlan = {
    id: 'plan-a',
    title: 'Advance bake-1',
    words: 'Advance bake-1.',
    confirmLabel: 'Confirm advance',
  };
  const planB: WritePlan = {
    id: 'plan-b',
    title: 'Rollback bake-2',
    words: 'Rollback bake-2.',
    confirmLabel: 'Confirm rollback',
  };

  test('stale confirm or keep with older planId never confirms or drops a newer plan', async () => {
    let resolveSettled: (() => void) | null = null;
    const settledPromise = new Promise<void>((resolve) => {
      resolveSettled = resolve;
    });
    const controller = createWriteConfirmController((step) => {
      if (step.kind === 'idle' && step.receipt) resolveSettled?.();
    });
    let sentA = 0;
    let sentB = 0;

    controller.ask(planA, async () => {
      sentA += 1;
      return { ok: true, words: 'A done.' };
    });
    controller.ask(planB, async () => {
      sentB += 1;
      return { ok: true, words: 'B done.' };
    });

    controller.confirm('plan-a');
    controller.confirm('');
    controller.keep('plan-a');
    expect(controller.getStep().kind).toBe('asking');
    expect(sentA).toBe(0);
    expect(sentB).toBe(0);

    controller.ask({ ...planA, id: '  \x1b[31m\u200b ' }, async () => ({ ok: false, words: 'bad' }));
    const current = controller.getStep();
    expect(current.kind === 'asking' && current.plan.id).toBe('plan-b');

    controller.confirm('plan-b');
    expect(controller.getStep().kind).toBe('sending');
    await settledPromise;
    const settled = controller.getStep();
    expect(settled.kind).toBe('idle');
    if (settled.kind === 'idle') {
      expect(settled.receipt?.planId).toBe('plan-b');
      expect(settled.receipt?.words).toBe('B done.');
    }
    expect(sentA).toBe(0);
    expect(sentB).toBe(1);
  });

  test('WriteConfirm wires planId into button clicks, adds accessible button names, and sanitizes/bounds text', () => {
    const confirmed: Array<string | undefined> = [];
    const kept: Array<string | undefined> = [];
    const ctrl: WriteConfirmControl = {
      step: {
        kind: 'asking',
        plan: {
          id: '\u200bplan-42\x1b[0m',
          title: `\u202e${'T'.repeat(160)}`,
          words: `\x1b[31mChange\u200b ${'W'.repeat(420)}`,
          confirmLabel: `\ufeffConfirm\u200b ${'C'.repeat(60)}`,
        },
      },
      open: true,
      ask: () => {},
      keep: (id) => kept.push(id),
      confirm: (id) => confirmed.push(id),
    };

    const tree = WriteConfirm({ control: ctrl });
    const buttons = findButtons(tree);
    expect(buttons).toHaveLength(2);
    buttons[0]!.props.onClick?.();
    buttons[1]!.props.onClick?.();
    expect(confirmed).toEqual(['plan-42']);
    expect(kept).toEqual(['plan-42']);

    const html = renderToStaticMarkup(<WriteConfirm control={ctrl} />);
    expect(html).toContain('data-plan-id="plan-42"');
    expect(html).toContain('aria-label="Confirm ');
    expect(html).toContain('aria-label="Keep without changing:');
    expect(UNSAFE_CTRL_RE.test(html)).toBe(false);

    const invalidHtml = renderToStaticMarkup(
      <WriteConfirm control={{ ...ctrl, step: { kind: 'asking', plan: { ...planA, id: '\x1b[31m\u200b' } } }} />,
    );
    expect(invalidHtml).toBe('');

    const receiptHtml = renderToStaticMarkup(
      <WriteConfirm
        control={{
          ...ctrl,
          step: { kind: 'idle', receipt: { ok: true, words: '\x1b[32m\u200bSaved\u202e', planId: 'plan-42' } },
        }}
      />,
    );
    expect(receiptHtml).toContain('aria-live="polite"');
    expect(receiptHtml).toContain('Saved');
    expect(UNSAFE_CTRL_RE.test(receiptHtml)).toBe(false);
  });
});

describe('ConfirmationFrame fail-closed planId matching & sanitization', () => {
  test('blocks stale planId clicks and forwards matching planId', () => {
    const decisions: Array<[string, string | undefined]> = [];
    const staleTree = ConfirmationFrame({
      id: 'frame-1',
      planId: 'plan-old',
      activePlanId: 'plan-new',
      title: 'Apply change',
      onDecision: (decision, planId) => decisions.push([decision, planId]),
    });
    const staleButtons = findButtons(staleTree);
    for (const btn of staleButtons) {
      if (btn.props['data-action'] === 'confirm' || btn.props['data-action'] === 'cancel') {
        expect(btn.props.disabled).toBe(true);
        btn.props.onClick?.();
      }
    }
    expect(decisions).toEqual([]);

    const staleHtml = renderToStaticMarkup(
      <ConfirmationFrame
        id="frame-1"
        planId="plan-old"
        activePlanId="plan-new"
        title="Apply change"
        onDecision={() => {}}
      />,
    );
    expect(staleHtml).toContain('data-stale="true"');
    expect(staleHtml).toContain('aria-label="Confirm: Apply change"');
    expect(staleHtml).toContain('aria-label="Cancel: Apply change"');

    const freshTree = ConfirmationFrame({
      id: 'frame-2',
      planId: 'plan-new',
      activePlanId: 'plan-new',
      title: 'Apply change',
      onDecision: (decision, planId) => decisions.push([decision, planId]),
    });
    const confirmBtn = findButtons(freshTree).find((b) => b.props['data-action'] === 'confirm')!;
    expect(confirmBtn.props.disabled).toBe(false);
    confirmBtn.props.onClick?.();
    expect(decisions).toEqual([['confirm', 'plan-new']]);
  });

  test('sanitizes and bounds display text and guards non-finite attempt', () => {
    const html = renderToStaticMarkup(
      <ConfirmationFrame
        id={'\u200bnonce-9\x1b[0m'}
        attempt={Number.NaN}
        previousError={'\x1b[31m\u202eFailed\u200b'}
        title={'\ufeffRestart\u202e gateway'}
        confirmLabel={'\x1b[32mRestart\u200b'}
        cancelLabel={'\u200bKeep'}
        onDecision={() => {}}
      />,
    );
    expect(html).toContain('data-id="nonce-9"');
    expect(html).toContain('data-attempt="1"');
    expect(html).toContain('data-previous-error="Failed"');
    expect(html).toContain('Restart gateway');
    expect(UNSAFE_CTRL_RE.test(html)).toBe(false);
  });
});

describe('CaptionStrip, DiagnosticEntryRows & ContextBudgetBars hardening', () => {
  test('CaptionStrip sanitizes speaker & text and sets polite aria-live', () => {
    const html = renderToStaticMarkup(
      <CaptionStrip
        kind="final"
        speaker={'\x1b[31m\u200bVulpine\u202e'}
        text={'\ufeffHello\u200b \x1b[32mworld\x1b[0m\u202e'}
      />,
    );
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-atomic="true"');
    expect(html).toContain('<span data-field="speaker">Vulpine</span>');
    expect(html).toContain('<p data-field="text">Hello world</p>');
    expect(UNSAFE_CTRL_RE.test(html)).toBe(false);

    const blankSpeaker = renderToStaticMarkup(
      <CaptionStrip kind="final" speaker={'\x1b[31m\u200b'} text="Clean" />,
    );
    expect(blankSpeaker).not.toContain('data-field="speaker"');
  });

  test('DiagnosticEntryRows guards non-finite timestamps and strips ANSI/bidi/zero-width from fields and JSON', () => {
    const html = renderToStaticMarkup(
      <DiagnosticEntryRows
        entries={[
          {
            id: 'e1',
            at: Number.NaN,
            source: '\x1b[31m\u200bgateway\u202e',
            event: 'voice_\u200bready\x1b[0m',
            data: { msg: 'ok\u202e\u200b\u009b31mred' },
          },
          {
            id: 'e2',
            at: Number.POSITIVE_INFINITY,
            source: 'mic',
            event: 'started',
          },
        ]}
        formatTime={(at) => new Date(at).toISOString()}
      />,
    );
    expect(html).not.toContain('NaN');
    expect(html).not.toContain('Invalid Date');
    expect(html).toContain('<time>—</time>');
    expect(html).toContain('<strong>gateway</strong>');
    expect(html).toContain('voice_<wbr/>ready');
    expect(UNSAFE_CTRL_RE.test(html)).toBe(false);
  });

  test('ContextBudgetBars clamps non-finite fills and exposes finite percentage labels', () => {
    const html = renderToStaticMarkup(
      <ContextBudgetBars tts={Number.NaN} conv={Number.POSITIVE_INFINITY} thoughts={-0} />,
    );
    expect(html).toContain('aria-label="Context budget"');
    expect(html).toContain('data-percent="0"');
    expect(html).toContain('aria-label="Speech budget: 0%"');
    expect(html).toContain('aria-label="Conversation budget: 0%"');
    expect(html).toContain('aria-label="Thoughts budget: 0%"');
    expect(html).not.toContain('NaN');
    expect(html).not.toContain('Infinity');
    expect(html).not.toContain('-0');

    const filled = renderToStaticMarkup(<ContextBudgetBars tts={0.426} conv={2} thoughts={-5} />);
    expect(filled).toContain('data-percent="43"');
    expect(filled).toContain('aria-label="Speech budget: 43%"');
    expect(filled).toContain('data-percent="100"');
    expect(filled).toContain('aria-label="Conversation budget: 100%"');
  });
});

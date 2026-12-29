import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import React from 'react';
import { initialTurnLog, reduceTurnLog, type TurnLog, type TurnLogInput } from '@voidfab/vulpine-voice-client/presentation';
import { MAX_ASK_CHARS, MAX_ASK_ITEMS } from '@voidfab/vulpine-voice-ui-state';
import { ConversationLog } from './ConversationLog';
import { MarkdownRenderer } from './MarkdownRenderer';
import { RenderPanel } from './render/RenderPanel';
import { createMarkdownText, transcriptToVerbatimText } from './transcriptText';
import { installDom, waitFor, type Dom } from '../tests/dom/harness';

const name = (speaker: string | null) => speaker ?? 'Reply';

function logOf(inputs: TurnLogInput[]): TurnLog {
  return inputs.reduce((log, input, index) => reduceTurnLog(log, input, 1_000 + index), initialTurnLog);
}

const asked = (method: string, options: string[]): TurnLogInput[] => [
  { type: 'typed_line', text: 'turn on a light', utteranceId: 'u1' },
  { type: 'brain_ui_request', method, title: 'Which light?', options, timeoutMs: 30_000 },
];

let dom: Dom;
beforeAll(async () => { dom = await installDom(); });
afterAll(async () => { await dom.uninstall(); });

const buttons = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>('.clAskActions button')];

describe('AskBlock answers by tap', () => {
  test('a select draws one button per option plus Cancel; a click sends the option text exactly', async () => {
    const sent: string[] = [];
    const log = logOf(asked('select', ['Kitchen lights', 'Hall lamp']));
    const mounted = await dom.render(<ConversationLog log={log} placement="inline" speakerName={name} onAnswer={(text) => { sent.push(text); return true; }} />);
    await waitFor(() => buttons(mounted.host).length > 0, 2000, 'the ask buttons');
    const found = buttons(mounted.host);
    expect(found.map((button) => button.textContent)).toEqual(['Kitchen lights', 'Hall lamp', 'Cancel']);
    expect(found.every((button) => button.type === 'button' && !button.disabled)).toBe(true);
    expect(found[1].getAttribute('aria-label')).toBe('Answer: Hall lamp');
    found[1].click();
    await waitFor(() => sent.length === 1, 2000, 'the answer');
    expect(sent).toEqual(['Hall lamp']);
    await waitFor(() => buttons(mounted.host).every((button) => button.disabled), 2000, 'the buttons to disable');
    mounted.unmount();
  });

  test('a confirm draws Yes / No and sends yes / no', async () => {
    const sent: string[] = [];
    const mounted = await dom.render(<ConversationLog log={logOf(asked('confirm', []))} placement="inline" speakerName={name} onAnswer={(text) => { sent.push(text); return true; }} />);
    await waitFor(() => buttons(mounted.host).length === 2, 2000, 'Yes / No');
    expect(buttons(mounted.host).map((button) => button.textContent)).toEqual(['Yes', 'No']);
    buttons(mounted.host)[0].click();
    await waitFor(() => sent.length === 1, 2000, 'the answer');
    expect(sent).toEqual(['yes']);
    mounted.unmount();
  });

  test('an input takes a labeled field and Send; the trimmed value is sent', async () => {
    const sent: string[] = [];
    const mounted = await dom.render(<ConversationLog log={logOf(asked('input', []))} placement="inline" speakerName={name} onAnswer={(text) => { sent.push(text); return true; }} />);
    await waitFor(() => mounted.host.querySelector('.clAskActions input') !== null, 2000, 'the field');
    const field = mounted.host.querySelector<HTMLInputElement>('.clAskActions input')!;
    expect(field.getAttribute('aria-label')).toBe('Your answer');
    const send = buttons(mounted.host).find((button) => button.textContent === 'Send')!;
    expect(send.disabled).toBe(true);
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!;
    setter.call(field, '  ten minutes ');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFor(() => !send.disabled, 2000, 'Send to enable');
    send.click();
    await waitFor(() => sent.length === 1, 2000, 'the answer');
    expect(sent).toEqual(['ten minutes']);
    mounted.unmount();
  });

  test('display-only without onAnswer, once answered, and on an observed session', async () => {
    const open = logOf(asked('select', ['Kitchen lights']));
    const without = await dom.render(<ConversationLog log={open} placement="inline" speakerName={name} />);
    expect(buttons(without.host)).toEqual([]);
    expect(without.host.textContent).toContain('waiting for your answer');
    without.unmount();

    const answered = logOf([...asked('select', ['Kitchen lights']), { type: 'brain_ui_answered', method: 'select', outcome: 'answered', answeredBy: 'voice' }]);
    const done = await dom.render(<ConversationLog log={answered} placement="inline" speakerName={name} onAnswer={() => true} />);
    expect(buttons(done.host)).toEqual([]);
    done.unmount();

    const observedTurn = { ...open, turns: open.turns.map((turn) => ({ ...turn, observed: true })) };
    const observed = await dom.render(<ConversationLog log={observedTurn} placement="inline" speakerName={name} onAnswer={() => true} />);
    expect(buttons(observed.host)).toEqual([]);
    observed.unmount();
  });

  test('strips control, ANSI, bidi, and zero-width characters from AskBlock and AskActions', async () => {
    const sent: string[] = [];
    const dirtyTitle = '\ufeff\x1b[31mWhich\x1b[0m \u202elight?\u202c\x07';
    const dirtyOpt1 = '\x1b]8;;https://evil.invalid\x07Kit\u200bchen\x1b]8;;\x07\u200e';
    const dirtyOpt2 = '\u061c\u2066Hall\n\tlamp\u2069\u200d\u0085';
    const onlyJunk = '\x1b[32m\u200b\u202e\x00\u009f';
    const log = logOf([
      { type: 'typed_line', text: 'turn on a light', utteranceId: 'u1' },
      { type: 'brain_ui_request', method: 'select', title: dirtyTitle, options: [dirtyOpt1, dirtyOpt2, onlyJunk], timeoutMs: 30_000 },
    ]);
    const mounted = await dom.render(<ConversationLog log={log} placement="inline" speakerName={name} onAnswer={(text) => { sent.push(text); return true; }} />);
    await waitFor(() => buttons(mounted.host).length > 0, 2000, 'sanitized ask buttons');
    expect(mounted.host.querySelector('.clAsk .clText')?.textContent).toBe('Which light? (Kitchen / Hall lamp)');
    const found = buttons(mounted.host);
    expect(found.map((button) => button.textContent)).toEqual(['Kitchen', 'Hall lamp', 'Cancel']);
    expect(found[1].getAttribute('aria-label')).toBe('Answer: Hall lamp');
    found[0].click();
    await waitFor(() => sent.length === 1, 2000, 'sanitized select answer');
    expect(sent).toEqual(['Kitchen']);
    mounted.unmount();

    const answered = {
      ...log,
      turns: log.turns.map((turn) => (turn.ask ? { ...turn, ask: { ...turn.ask, answer: '\x1b[33m\u202eHall\u200c lamp\x1b[0m\u200f', outcome: 'answered', answeredBy: 'text' } } : turn)),
    };
    const done = await dom.render(<ConversationLog log={answered} placement="inline" speakerName={name} onAnswer={() => true} />);
    expect(done.host.querySelector('.clAskAnswer')?.textContent).toBe('you: Hall lamp (answered by text)');
    done.unmount();

    const inputSent: string[] = [];
    const inputMounted = await dom.render(<ConversationLog log={logOf(asked('input', []))} placement="inline" speakerName={name} onAnswer={(text) => { inputSent.push(text); return true; }} />);
    await waitFor(() => inputMounted.host.querySelector('.clAskActions input') !== null, 2000, 'input field');
    const field = inputMounted.host.querySelector<HTMLInputElement>('.clAskActions input')!;
    expect(field.maxLength).toBe(MAX_ASK_CHARS);
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!;
    setter.call(field, ' \ufeff\x1b[31mten\u202e\tminutes\x1b[0m\u200b ');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    const send = buttons(inputMounted.host).find((button) => button.textContent === 'Send')!;
    await waitFor(() => !send.disabled, 2000, 'Send enabled');
    send.click();
    await waitFor(() => inputSent.length === 1, 2000, 'sanitized input answer');
    expect(inputSent).toEqual(['ten minutes']);
    inputMounted.unmount();
  });

  test('renders duplicate normalized select options with unique keys and no React key warnings', async () => {
    const errors: string[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')); };
    try {
      const log = logOf(asked('select', ['Kitchen', '\x1b[31mKitchen\x1b[0m', 'Kitchen\u200b']));
      const mounted = await dom.render(<ConversationLog log={log} placement="inline" speakerName={name} onAnswer={() => true} />);
      await waitFor(() => buttons(mounted.host).length === 4, 2000, 'duplicate option buttons');
      expect(buttons(mounted.host).map((button) => button.textContent)).toEqual(['Kitchen', 'Kitchen', 'Kitchen', 'Cancel']);
      expect(errors.filter((line) => /same key|unique.*key/i.test(line))).toEqual([]);
      mounted.unmount();
    } finally {
      console.error = origError;
    }
  });

  test('caps AskBlock preview options and action buttons to MAX_ASK_ITEMS', async () => {
    const many = Array.from({ length: MAX_ASK_ITEMS + 5 }, (_, index) => `Option ${index + 1}`);
    const base = logOf(asked('select', ['Option 1']));
    const overflowLog: TurnLog = {
      ...base,
      turns: base.turns.map((turn) => (turn.ask ? { ...turn, ask: { ...turn.ask, options: many } } : turn)),
    };
    const mounted = await dom.render(<ConversationLog log={overflowLog} placement="inline" speakerName={name} onAnswer={() => true} />);
    await waitFor(() => buttons(mounted.host).length > 0, 2000, 'capped ask buttons');
    const preview = mounted.host.querySelector('.clAskOptions')?.textContent ?? '';
    expect(preview).toContain(`Option ${MAX_ASK_ITEMS}`);
    expect(preview).not.toContain(`Option ${MAX_ASK_ITEMS + 1}`);
    expect(buttons(mounted.host).length).toBe(MAX_ASK_ITEMS + 1);
    mounted.unmount();
  });

  test('strips ANSI, bidi overrides, and zero-width/BOM from wire text fields across ConversationLog', async () => {
    const base = logOf([
      { type: 'typed_line', text: 'clean', utteranceId: 'u-wire' },
      { type: 'turn_started', turnId: 't-wire', character: 'operator' },
      { type: 'assistant_delta', turnId: 't-wire', delta: 'Safe reply.' },
    ]);
    const turn = base.turns[0]!;
    const log: TurnLog = {
      ...base,
      turns: [
        {
          ...turn,
          user: {
            ...turn.user!,
            lines: [
              '\ufeff\x1b[31mLine\x1b[0m one\n\u202eLine\u200b two\u202c\x07',
              '\x1b]8;;https://evil.invalid\x07Line three\x1b]8;;\x07\u200f',
            ],
          },
          actions: [
            {
              key: 'a1',
              label: '\x1b[32m\u202efleet\u200b status\x1b[0m\ufeff',
              state: 'ok',
              via: 'brain',
              ms: 42,
              note: null,
            },
          ],
          error: {
            code: 'err',
            message: '\ufeff\x1b]0;spoof\x07\x1b[31mGateway\u202e timeout\u200b\x1b[0m\x00',
          },
        },
        {
          ...turn,
          key: 'door-1',
          kind: 'door',
          turnId: null,
          user: null,
          reply: '',
          actions: [
            {
              key: 'd1',
              label: '\x1b[33mDoor\u202e call\x1b[0m',
              state: 'ok',
              via: 'door',
              ms: 12,
              note: '\x1b[31m\u202eAllowed\u200b note\ufeff\x1b[0m',
            },
          ],
          error: null,
        },
      ],
      jobs: [
        {
          key: 'j-live',
          id: 'bg:1',
          kind: 'background',
          label: '\ufeff\x1b[36mBuild\u202e job\u200b\x1b[0m',
          state: 'running',
          inferred: false,
          turnKey: turn.key,
          startedAtMs: 1_000,
          settledAtMs: null,
          detail: '\x1b]8;;https://evil.invalid\x07Step\x1b]8;;\x07 \u202e2/3\u200b\ufeff',
        },
        {
          key: 'j-done',
          id: 'bg:2',
          kind: 'background',
          label: '\x1b[32mDone\u200c job\x1b[0m',
          state: 'done',
          inferred: false,
          turnKey: turn.key,
          startedAtMs: 1_000,
          settledAtMs: 2_000,
          detail: '\x1b[31m\u202e\u200b\ufeff',
        },
      ],
    };
    const dirtySpeaker = () => '\ufeff\x1b[35m\u202eColonel\u200b\x1b[0m';
    const mounted = await dom.render(
      <ConversationLog
        log={log}
        placement="inline"
        speakerName={dirtySpeaker}
        liveCaption={'\ufeff\x1b[33mPartial\u202e\twords\u200b\x1b[0m\x1b]0;x\x07'}
      />,
    );
    expect(mounted.host.querySelector('.clUser:not(.clLive) .clText')?.textContent).toBe('Line one\nLine two Line three');
    const chip = mounted.host.querySelector('.clChip')!;
    expect(chip.querySelector('.clChipLabel')?.textContent).toBe('fleet status');
    expect(chip.getAttribute('aria-label')).toBe('fleet status: done, 42 ms');
    expect(mounted.host.querySelector('.clNote')?.textContent).toBe('Allowed note');
    expect(mounted.host.querySelector('.clReply .clWho')?.textContent).toBe('Colonel');
    expect(mounted.host.querySelector('.clRunning .clJobLabel')?.textContent).toBe('Build job');
    const turnJobLabels = [...mounted.host.querySelectorAll('.clTurn .clJobLabel')].map((el) => el.textContent);
    expect(turnJobLabels).toEqual(['Build job', 'Done job']);
    const turnJobDetails = [...mounted.host.querySelectorAll('.clTurn .clJobDetail')].map((el) => el.textContent);
    expect(turnJobDetails).toEqual(['Step 2/3']);
    expect(mounted.host.querySelector('.clError')?.textContent).toBe('Error Gateway timeout');
    expect(mounted.host.querySelector('.clLive .clText')?.textContent).toBe('Partial words');
    mounted.unmount();

    const junkLive = await dom.render(
      <ConversationLog log={initialTurnLog} placement="inline" speakerName={name} liveCaption={'\x1b[31m\u202e\u200b\ufeff'} />,
    );
    expect(junkLive.host.querySelector('.clLive')).toBeNull();
    expect(junkLive.host.querySelector('.drawerEmpty')?.textContent).toBe('Nothing said yet.');
    junkLive.unmount();
  });

  test('strips ANSI, controls, bidi, and zero-width from Markdown replies, verbatim transcripts, and floating RenderPanel', async () => {
    const RichMarkdown = createMarkdownText(async () => ({ MarkdownRenderer }));
    const dirtyReply = [
      '\ufeff\x1b[31m**green**\x1b[0m\x1bPignored-dcs\x1b\\',
      '',
      '- \u202eitem\u200b one\u202c\x07',
      '',
      '\x1b]8;;https://evil.invalid\x07safe link\x1b]8;;\x07\u061c \u2066`ok`\u2069\u0085',
      '',
      '| a | b |',
      '| - | - |',
      '| 1 | \x1b[32m2\x1b[0m\u200d |',
    ].join('\n');
    const mdMounted = await dom.render(<RichMarkdown text={dirtyReply} />);
    await waitFor(() => Boolean(mdMounted.host.querySelector('strong')), 2000, 'rich sanitized markdown');
    expect(mdMounted.host.querySelector('strong')?.textContent).toBe('green');
    expect(mdMounted.host.querySelector('li')?.textContent).toBe('item one');
    expect(mdMounted.host.querySelector('code')?.textContent).toBe('ok');
    expect([...mdMounted.host.querySelectorAll('table td')].map((cell) => cell.textContent)).toEqual(['1', '2']);
    expect(mdMounted.host.textContent).toContain('safe link');
    // oxlint-disable-next-line no-control-regex
    expect(mdMounted.host.textContent).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]|ignored-dcs|evil\.invalid/);
    mdMounted.unmount();

    const junkReplyLog = logOf([
      { type: 'turn_started', turnId: 't-junk', character: 'operator' },
      { type: 'assistant_delta', turnId: 't-junk', delta: '\ufeff\x1b[31m\u202e\u200b\x07' },
    ]);
    const junkReplyMounted = await dom.render(<ConversationLog log={junkReplyLog} placement="inline" speakerName={name} />);
    expect(junkReplyMounted.host.querySelector('.clReply')).toBeNull();
    junkReplyMounted.unmount();

    const verbatim = transcriptToVerbatimText([
      {
        speaker: '\ufeff\x1b[35m\u202eOperator\u200b\x1b[0m',
        text: '\x1b[31m**raw**\x1b[0m\r\n\x1b]0;spoof\x07\u202eline\u200c two\r\u061c\u2066!\u2069\x00',
        at: '14:30',
      },
    ]);
    expect(verbatim).toBe('OPERATOR\n**raw**\r\nline two!');

    const dirtyPanel = await dom.render(
      <RenderPanel
        frame={{
          renderId: 'r-dirty',
          kind: 'table.v1',
          status: 'complete',
          ttlMs: null,
          turnId: null,
          data: {
            title: '\ufeff\x1b]8;;https://evil.invalid\x07\x1b[31mStatus\u202e & <ok>\u200b\x1b[0m\x1b]8;;\x07\u061c\u0085',
            columns: ['Item'],
            rows: [['Row 1']],
          },
        }}
        onDismiss={() => {}}
        home="rail"
      />,
    );
    const aside = dirtyPanel.host.querySelector('aside.renderPanel')!;
    expect(aside.getAttribute('aria-label')).toBe('Status & <ok>');
    expect(dirtyPanel.host.querySelector('.renderTitle')?.textContent).toBe('Status & <ok>');
    dirtyPanel.unmount();

    const junkTitlePanel = await dom.render(
      <RenderPanel
        frame={{
          renderId: 'r-junk-title',
          kind: 'table.v1',
          status: 'complete',
          ttlMs: null,
          turnId: null,
          data: { title: '\x1b[31m\u202e\u200b\ufeff\x00', columns: ['Item'], rows: [['Row 1']] },
        }}
        onDismiss={() => {}}
        home="rail"
      />,
    );
    expect(junkTitlePanel.host.querySelector('aside.renderPanel')?.getAttribute('aria-label')).toBe('Table');
    expect(junkTitlePanel.host.querySelector('.renderTitle')?.textContent).toBe('Table');
    junkTitlePanel.unmount();

    const dirtyPending = await dom.render(
      <RenderPanel
        frame={null}
        onDismiss={() => {}}
        pending={{ show: 'failed', shape: 'card', words: '\ufeff\x1b[31mCard\u202e failed\u200b\x1b[0m\x07' }}
      />,
    );
    expect(dirtyPending.host.querySelector('.pnlSkelWords')?.textContent).toBe('Card failed');
    dirtyPending.unmount();
  });
});

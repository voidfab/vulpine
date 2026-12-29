import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { confirmationRender, createConfirmation } from '../src/index';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '../src/confirmation.ts');

describe('confirmationRender', () => {
  test('streaming has no respond; ready makes it executable; settle clears respond', () => {
    const handle = createConfirmation('tool-1', {
      streaming: true,
      registrationAgentId: 'registry.voice',
      runtimeAgentId: 'session-9',
    });
    const streaming = confirmationRender(handle);
    expect(streaming.status).toBe('streaming');
    expect(streaming.respond).toBeUndefined();
    expect(streaming.result).toBeUndefined();
    expect(streaming.registrationAgentId).toBe('registry.voice');
    expect(streaming.runtimeAgentId).toBe('session-9');
    expect(streaming.registrationAgentId).not.toBe(streaming.runtimeAgentId);

    handle.ready();
    const executable = confirmationRender(handle);
    expect(executable.status).toBe('executable');
    expect(executable.respond?.('confirm')).toBe('confirm');

    const settled = confirmationRender(handle);
    expect(settled.status).toBe('settled');
    expect(settled.respond).toBeUndefined();
    expect(settled.result).toBe('confirm');
  });

  test('visual close does not leave streaming or settle', () => {
    const handle = createConfirmation('tool-2', { streaming: true });
    handle.visualClose();
    expect(confirmationRender(handle).status).toBe('streaming');
    expect(handle.settled).toBeNull();
  });
});

describe('createConfirmation abort', () => {
  test('abort rejects the choice instead of resolving empty', async () => {
    const handle = createConfirmation('tool-3');
    const pending = handle.choice.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({
        ok: false as const,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    handle.abort();
    const outcome = await pending;
    expect(outcome).toEqual({ ok: false, message: 'Human-in-the-loop interaction aborted' });
    expect(handle.aborted).toBe(true);
    expect(handle.expired).toBe(true);
    expect(handle.settled).toBeNull();
    expect(handle.decide('confirm')).toBe('expired');
    expect(confirmationRender(handle).status).toBe('settled');
    expect(confirmationRender(handle).respond).toBeUndefined();
    expect(confirmationRender(handle).result).toBe('expired');
  });
});

describe('confirmation render source', () => {
  test('does not adopt CopilotKit', () => {
    const src = readFileSync(SRC, 'utf8');
    expect(src).not.toContain('CopilotKit');
    expect(src).not.toContain('@copilotkit');
    expect(src).not.toContain('ReactHumanInTheLoop');
  });
});

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  confirmationActionId,
  createConfirmation,
  createConfirmationGate,
} from '../src/index';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '../src/confirmation.ts');

describe('confirmationActionId', () => {
  test('is content-stable across key order and omitted path/props', () => {
    const left = confirmationActionId({
      name: 'focus-pane',
      path: 'herdr',
      props: { pane: 'ops', attempt: 2 },
    });
    const right = confirmationActionId({
      name: 'focus-pane',
      path: 'herdr',
      props: { attempt: 2, pane: 'ops' },
    });
    expect(left).toBe(right);
    expect(left).toMatch(/^vui:[0-9a-f]{16}$/);
    expect(confirmationActionId({ name: 'focus-pane' })).toBe(
      confirmationActionId({ name: 'focus-pane', path: '', props: {} }),
    );
    expect(confirmationActionId({ name: 'focus-pane' })).not.toBe(
      confirmationActionId({ name: 'admit-recipe' }),
    );
  });
});

describe('createConfirmationGate restart', () => {
  test('restart expires the live handle; a later decide is expired', async () => {
    const gate = createConfirmationGate();
    const id = confirmationActionId({ name: 'focus-pane', path: 'herdr' });
    const live = gate.open(id);
    live.visualClose();
    expect(live.settled).toBeNull();
    gate.restart();
    expect(live.expired).toBe(true);
    expect(live.decide('confirm')).toBe('expired');
    expect(await live.choice).toBe('expired');

    const next = gate.open(id);
    expect(next).not.toBe(live);
    expect(next.expired).toBe(false);
    expect(next.decide('confirm')).toBe('confirm');
    expect(await next.choice).toBe('confirm');
  });

  test('awaitChoice is one promise keyed by the content-stable id', async () => {
    const gate = createConfirmationGate();
    const spec = { name: 'admit-recipe', path: 'herdr', props: { recipe: 'bounded' } };
    const pending = gate.awaitChoice(spec);
    const handle = gate.open(confirmationActionId({ name: 'other' }));
    expect(handle.id).toBe(confirmationActionId(spec));
    handle.decide('cancel');
    expect(await pending).toBe('cancel');
  });

  test('settled handle survives restart; the slot is free', () => {
    const gate = createConfirmationGate();
    const first = gate.open('done');
    expect(first.decide('confirm')).toBe('confirm');
    gate.restart();
    expect(first.expired).toBe(false);
    expect(first.settled).toBe('confirm');
    expect(gate.open('next').id).toBe('next');
  });
});

describe('createConfirmation choice', () => {
  test('visual close does not resolve the choice', async () => {
    const handle = createConfirmation('live');
    handle.visualClose();
    let resolved: string | undefined;
    void handle.choice.then((value) => {
      resolved = value;
    });
    await Promise.resolve();
    expect(resolved).toBeUndefined();
    expect(handle.decide('confirm')).toBe('confirm');
    expect(await handle.choice).toBe('confirm');
  });
});

describe('confirmation source', () => {
  test('does not vendor Channels adapters or sha1', () => {
    const src = readFileSync(SRC, 'utf8');
    expect(src).not.toContain('channels');
    expect(src).not.toContain('sha1');
    expect(src).not.toContain('store.adapter');
    expect(src).not.toContain('ck:');
  });
});

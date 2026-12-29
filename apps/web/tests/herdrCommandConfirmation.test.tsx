import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { HerdrCommandConfirmationDialog } from '../src/HerdrCommandConfirmationDialog';

describe('HerdrCommandConfirmationDialog', () => {
  test('renders an explicit choice bound to the closed recipe and exact owned pane', () => {
    const decisions: boolean[] = [];
    const html = renderToStaticMarkup(<HerdrCommandConfirmationDialog
      challenge={{
        action: 'herdr.pane.command',
        capability: 'herdr.pane.command',
        ownershipId: 'owned-1',
        recipe: 'working_directory',
        paneId: 'workspace:pane-2',
        sessionId: 'session-1',
        nonce: 'nonce-command-1',
        expiresAtMs: Date.now() + 20_000,
      }}
      onDecision={(approved) => decisions.push(approved)}
    />);

    expect(decisions).toEqual([]);
    expect(html).toContain('data-chrome="confirmation"');
    expect(html).toContain('data-id="nonce-command-1"');
    expect(html).toContain('Working directory');
    expect(html).toContain('workspace:pane-2');
    expect(html).toContain('Approve bounded recipe admission?');
    expect(html).toContain('will return a hold and will not execute it');
    expect(html).toContain('data-chrome="confirmation-case"')
    expect(html).toContain('data-status="offered"')
    expect(html).toContain('Approve');
    expect(html).toContain('Cancel');
    expect(html).not.toContain('argv');
    expect(html).not.toContain('environment');
    expect(html).not.toContain('cwd');
  });
});

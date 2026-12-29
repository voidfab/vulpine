import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { HerdrFocusConfirmationDialog } from '../src/HerdrFocusConfirmationDialog';

describe('HerdrFocusConfirmationDialog', () => {
  test('renders an explicit human choice for the exact pane and never decides while rendering', () => {
    const decisions: boolean[] = [];
    const html = renderToStaticMarkup(<HerdrFocusConfirmationDialog
      challenge={{
        action: 'herdr.pane.focus',
        capability: 'herdr.pane.focus',
        paneId: 'workspace:pane-1',
        sessionId: 'session-1',
        nonce: 'nonce-1',
        expiresAtMs: Date.now() + 30_000,
      }}
      onDecision={(approved) => decisions.push(approved)}
    />);

    expect(decisions).toEqual([]);
    expect(html).toContain('data-chrome="confirmation"');
    expect(html).toContain('data-id="nonce-1"');
    expect(html).toContain('workspace:pane-1');
    expect(html).toContain('data-chrome="confirmation-case"')
    expect(html).toContain('data-status="offered"')
    expect(html).toContain('Focus pane');
    expect(html).toContain('Cancel');
    expect(html).not.toContain('command');
    expect(html).not.toContain('keys');
    expect(html).not.toContain('close');
    expect(html).not.toContain('worktree');
    expect(html).not.toContain('layout');
  });
});

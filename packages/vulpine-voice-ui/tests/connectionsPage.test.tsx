import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  ConnectionsNext,
  ConnectionsPage,
  connectionStatus,
  connectionTone,
  connectionsFromCensus,
  connectionsSummary,
  stepParts,
  type ConnectionRow,
  type ConnectionsView,
} from '../src/index';

const row = (id: string, state: string, extra: Partial<ConnectionRow> = {}): ConnectionRow => ({
  id,
  label: `Label ${id}`,
  state,
  ...(state === 'ok' ? {} : { next_step: `Next step for ${id}.` }),
  unlocks: `Unlocks ${id}.`,
  tools: [`pi_${id}`],
  action: `Connect ${id}`,
  guide: `runtime/${id}/README.md`,
  steps: [`Install \`${id}ctl\` on the gateway host.`, 'Then wait.'],
  ...extra,
});

const view = (rows: ConnectionRow[], extra: Partial<ConnectionsView> = {}): ConnectionsView => ({
  source: 'this_mac',
  rows,
  left: rows.filter((r) => r.state === 'not_set_up' || r.state === 'degraded').length,
  all_set: false,
  summary: '1 of 3 connected.',
  ...extra,
});

describe('the Connections page', () => {
  test('one row per connector sent, each with its state, unlocks, next step and action', () => {
    const html = renderToStaticMarkup(
      <ConnectionsPage view={view([row('alpha', 'not_set_up'), row('beta', 'ok'), row('gamma', 'off')])} onClose={() => {}} />,
    );
    expect(html.match(/data-connection="/g)?.length).toBe(3);
    expect(html).toContain('data-connection="alpha" data-tone="wait"');
    expect(html).toContain('data-connection="beta" data-tone="on"');
    expect(html).toContain('data-connection="gamma" data-tone="quiet"');
    expect(html).toContain('Unlocks alpha.');
    expect(html).toContain('Next step for alpha.');
    expect(html).toContain('>Connect alpha</button>');
    expect(html).toContain('>Show steps</button>');
    expect(html).toContain('<code>pi_alpha</code>');
    expect(html).not.toContain('data-connection-how');
    expect(html).toContain('>Later</button>');
  });

  test('a row opened shows the README steps with code spans, and where they come from', () => {
    const html = renderToStaticMarkup(<ConnectionsPage view={view([row('alpha', 'not_set_up')])} initialOpen={['alpha']} />);
    expect(html).toContain('data-connection-how="alpha"');
    expect(html).toContain('<span>Install </span><code>alphactl</code><span> on the gateway host.</span>');
    expect(html).toContain('<code>runtime/alpha/README.md</code>');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('>Hide steps</button>');
  });

  test('no record on this Mac says where connections are set up, and the permissions page draws no way there', () => {
    const elsewhere = view([], { source: 'elsewhere', summary: 'Connections are set up on the Mac the gateway runs on.' });
    const html = renderToStaticMarkup(<ConnectionsPage view={elsewhere} onClose={() => {}} />);
    expect(html).toContain('data-connections="elsewhere"');
    expect(html).toContain('Connections are set up on the Mac the gateway runs on.');
    expect(html).toContain('>Done</button>');
    expect(renderToStaticMarkup(<ConnectionsNext view={elsewhere} onOpen={() => {}} />)).toBe('');
    const pending = renderToStaticMarkup(<ConnectionsNext view={view([row('alpha', 'not_set_up')])} onOpen={() => {}} />);
    expect(pending).toContain('Connect accounts (1)');
  });

  test('a stale record is drawn with a note', () => {
    const html = renderToStaticMarkup(<ConnectionsPage view={view([row('alpha', 'ok')], { source: 'stale' })} />);
    expect(html).toContain('it may be stopped');
  });
});

describe('the model', () => {
  test('tones and words', () => {
    expect(['ok', 'not_set_up', 'degraded', 'off', 'later'].map(connectionTone)).toEqual(['on', 'wait', 'off', 'quiet', 'quiet']);
    expect(connectionStatus('degraded')).toBe('Not healthy');
    expect(connectionStatus('newer_word')).toBe('newer_word');
    expect(stepParts('run `a` then `b`')).toEqual([
      { code: false, text: 'run ' },
      { code: true, text: 'a' },
      { code: false, text: ' then ' },
      { code: true, text: 'b' },
    ]);
  });

  test('the census join keeps the connections order and needs each row', () => {
    const rows = connectionsFromCensus({
      rows: [
        { id: 'mail', label: 'Gmail', state: 'ok' },
        { id: 'whatsapp', label: 'WhatsApp', state: 'not_set_up', why: 'not linked', next_step: 'Link it.' },
      ],
      connections: [
        { id: 'whatsapp', unlocks: 'u', tools: ['pi_whatsapp'], action: 'Link WhatsApp', guide: 'runtime/messages/README.md', steps: ['s'] },
        { id: 'dot', unlocks: 'u', tools: ['pi_dot'], action: 'Set up the Dot', guide: 'runtime/dot_worker/README.md', steps: ['s'] },
        { id: 'mail', unlocks: 'u', tools: ['pi_mail'], action: 'Sign in', guide: 'tools/mail/README.md', steps: ['s'] },
      ],
    });
    expect(rows.map((r) => r.id)).toEqual(['whatsapp', 'mail']);
    expect(rows[0]).toMatchObject({ label: 'WhatsApp', state: 'not_set_up', why: 'not linked', next_step: 'Link it.' });
    expect(connectionsFromCensus({ rows: [] })).toEqual([]);
    expect(connectionsSummary(rows)).toBe('1 of 2 connected · 1 waiting on you');
    expect(connectionsSummary([])).toBe('No connector is registered on this gateway.');
  });
});

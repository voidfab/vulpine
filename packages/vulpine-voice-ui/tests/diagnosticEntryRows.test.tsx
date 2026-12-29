import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { DiagnosticEntryRows } from '../src/index';

describe('DiagnosticEntryRows', () => {
  test('renders newest first, with the data only when it has keys', () => {
    const html = renderToStaticMarkup(
      <DiagnosticEntryRows
        entries={[
          { id: 'a', at: 1, source: 'gateway', event: 'phase', data: { phase: 'idle' } },
          { id: 'b', at: 2, source: 'mic', event: 'started', data: {} },
        ]}
        formatTime={(at) => `t${at}`}
      />,
    );
    expect(html).toBe(
      '<article><time>t2</time><strong>mic</strong><span>started</span></article>'
        + '<article><time>t1</time><strong>gateway</strong><span>phase</span><code>{&quot;phase&quot;:&quot;idle&quot;}</code></article>',
    );
  });
});

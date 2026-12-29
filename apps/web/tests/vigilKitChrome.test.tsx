import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { VigilChromeDescribe, VigilLiveCaption, VigilOperationsStatus, VigilPhaseLamp } from '../src/VigilKitChrome';
import { vigilVoiceChrome } from '../src/voiceChrome';

describe('VigilLiveCaption', () => {
  test('paints the uncommitted partial as a caption row, never as a bubble', () => {
    const html = renderToStaticMarkup(<VigilLiveCaption text="partial words" />);
    expect(html).toContain('partial words');
    expect(html).toContain('data-kind="partial"');
    expect(html).not.toContain('speakerBadge');
    expect(renderToStaticMarkup(<VigilLiveCaption text="" />)).toBe('');
  });
});

describe('VigilPhaseLamp', () => {
  test('renders a kit phase LED and holds it static under reduced motion', () => {
    const chrome = vigilVoiceChrome({ session: 'speaking', prefersReducedMotion: true });
    const html = renderToStaticMarkup(<VigilPhaseLamp chrome={chrome} />);
    expect(html).toContain('data-chrome="phase-led"');
    expect(html).toContain('data-mode="on"');
    expect(html).toContain('data-animated="false"');
  });
});

describe('VigilChromeDescribe', () => {
  test('renders closed describeVoiceChrome rows', () => {
    const html = renderToStaticMarkup(
      <VigilChromeDescribe chrome={vigilVoiceChrome({ session: 'speaking' })} />,
    );
    expect(html).toContain('data-chrome="describe"');
    expect(html).toContain('data-row-id="led"');
    expect(html).toContain('blinking');
    expect(html).toContain('data-row-id="session"');
  });
});

describe('VigilOperationsStatus', () => {
  test('renders dual client/agent status from chrome', () => {
    const chrome = vigilVoiceChrome({ session: 'listening' });
    const html = renderToStaticMarkup(<VigilOperationsStatus chrome={chrome} connected />);
    expect(html).toContain('data-chrome="client-agent-status"');
    expect(html).toContain('data-kind="client"');
    expect(html).toContain('data-status="ready"');
    expect(html).toContain('data-kind="agent"');
  });
});

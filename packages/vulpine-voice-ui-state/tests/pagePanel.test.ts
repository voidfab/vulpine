import { describe, expect, test } from 'bun:test';

import {
  frameAsCard,
  KIT_UNDECLARED_FRAMES,
  PAGE_CARD_NOTE,
  PAGE_FRAME_SANDBOX,
  PANEL_RENDER_KINDS,
  pageSpecOf,
  pageUrlOk,
} from '../src/index';

const RETRO = {
  name: 'retro-weather',
  title: 'Retro weather',
  summary: 'Retro weather, a web page.',
  url: 'https://weather.com/retro/',
};

describe('a page body', () => {
  test('the seed page passes as it is', () => {
    expect(pageSpecOf(RETRO)).toEqual(RETRO);
  });

  test('only https with a plain host, as the gateway checks it', () => {
    for (const url of ['https://weather.com/retro/', 'https://example.org', 'https://example.org:8443/a?b=c#d']) expect(pageUrlOk(url)).toBe(true);
    for (const url of [
      'http://weather.com/retro/',
      'javascript:alert(1)',
      'data:text/html,hi',
      'https://',
      'https:///path',
      'https://user:pw@example.org/',
      'https://exa mple.org/',
      'https://example.org/"onload',
      'https://example.org/<x>',
      'HTTPS://example.org/',
      `https://example.org/${'a'.repeat(600)}`,
    ]) expect(pageUrlOk(url)).toBe(false);
  });

  test('a body with another field, a bad name or bad text is not a page', () => {
    expect(pageSpecOf({ ...RETRO, sandbox: 'allow-top-navigation' })).toBeNull();
    expect(pageSpecOf({ ...RETRO, name: 'Retro Weather' })).toBeNull();
    expect(pageSpecOf({ ...RETRO, title: '<b>x</b>' })).toBeNull();
    expect(pageSpecOf({ ...RETRO, url: 'http://weather.com/retro/' })).toBeNull();
    expect(pageSpecOf({ name: 'retro-weather' })).toBeNull();
    expect(pageSpecOf(null)).toBeNull();
    expect(pageSpecOf(Object.create(RETRO))).toBeNull();
    expect(pageSpecOf(Object.assign(Object.create({ sandbox: 'allow-top-navigation' }), RETRO))).toBeNull();
    expect(pageSpecOf(Object.assign(new Date(), RETRO))).toBeNull();
    expect(pageSpecOf(Object.assign(Object.create(null), RETRO))).toEqual(RETRO);
    expect(pageSpecOf({ ...RETRO, summary: 'bad\uDC00summary' })).toBeNull();
  });
});

describe('the frame and the card', () => {
  test('the sandbox runs the page and nothing else', () => {
    expect(PAGE_FRAME_SANDBOX).toBe('allow-scripts allow-same-origin');
    expect(PAGE_FRAME_SANDBOX).not.toContain('top-navigation');
    expect(PAGE_FRAME_SANDBOX).not.toContain('popups');
  });

  test("a page's card says the panel cannot show web pages, and never carries its address", () => {
    const card = frameAsCard('page.v1', RETRO);
    expect(card).not.toBeNull();
    expect(card?.title).toBe('Retro weather');
    expect(card?.note).toBe(PAGE_CARD_NOTE);
    expect(JSON.stringify(card)).not.toContain('https://');
    expect(frameAsCard('page.v1', { ...RETRO, url: 'http://x.example/' })).toBeNull();
  });

  test('a kit frontend (the Glyph) declares page.v1: it hosts pages', () => {
    expect(KIT_UNDECLARED_FRAMES).not.toContain('page.v1');
    expect(PANEL_RENDER_KINDS).toContain('page.v1');
  });
});

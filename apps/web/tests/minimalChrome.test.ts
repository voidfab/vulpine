import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';

const path = new URL('../src/minimalChrome.css', import.meta.url);
const css = existsSync(path) ? readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '') : '';
const frame = readFileSync(new URL('../src/frame/MinimalFrame.css', import.meta.url), 'utf8');

function tokens(name: string): string[] {
  return [...css.matchAll(new RegExp(`${name}:\\s*(#[a-f0-9]{6})\\s*;`, 'g'))].map((match) => match[1]!);
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
    .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}

function contrast(ink: string, ground: string): number {
  const values = [luminance(ink), luminance(ground)].sort((a, b) => b - a);
  return (values[0]! + 0.05) / (values[1]! + 0.05);
}

describe('Minimal owns a shared neutral presentation, not just a conversation recolor', () => {
  test('the shell and frame share light/dark tokens so sibling menus inherit them', () => {
    expect(css).toContain('.shell.frame-minimal');
    expect(css).toContain('.minimalFrame');
    for (const name of ['ground', 'paper', 'well', 'ink', 'quiet', 'line', 'accent', 'button', 'button-ink', 'error']) {
      expect(tokens(`--minimal-${name}`).length, name).toBe(2);
    }
    expect(frame).not.toMatch(/--minimal-(?:ground|paper|ink):/);
  });

  test('normal and secondary text and primary actions clear AA in both themes', () => {
    const grounds = ['ground', 'paper', 'well'].map((name) => tokens(`--minimal-${name}`));
    const inks = ['ink', 'quiet', 'accent', 'error'].map((name) => tokens(`--minimal-${name}`));
    expect(grounds.flat().length).toBe(6);
    for (let theme = 0; theme < 2; theme += 1) {
      for (const group of grounds) for (const ink of inks) {
        expect(contrast(ink[theme]!, group[theme]!)).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(tokens('--minimal-button-ink')[theme]!, tokens('--minimal-button')[theme]!)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('menus, approvals, model picker, failure and recovery notices are explicitly covered', () => {
    for (const surface of ['.minimalSettings', '.modelDropdownMenu', '.herdrConfirmationModal', '.vigilFault', '.vigilSttFault', '.vigilBrowserStt', '.vigilReadingPosition', '.renderPanel']) {
      expect(css, surface).toContain(surface);
    }
    expect(css).toContain('"Helvetica Neue", Helvetica, Arial, sans-serif');
    expect(css).toContain('text-transform: none');
    expect(css).toContain('letter-spacing: normal');
  });

  test('pressure keeps a reader floor without making long history size the whole page', () => {
    const root = /\.minimalFrame\s*\{([^}]+)\}/.exec(frame)?.[1] ?? '';
    expect(root).toContain('minmax(min-content, 1fr)');
    expect(root).toContain('overflow-y: auto');
    expect(frame).toContain('min-height: 8rem');
    expect(frame).toContain('contain: size');
    expect(frame).not.toContain('minmax(120px, 1fr)');
  });
});

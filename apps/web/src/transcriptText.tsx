import { useEffect, useMemo, useSyncExternalStore, type ComponentType } from 'react';
import type { VigilSession, TranscriptLine } from './session/useVigilSession';
import { cleanDisplayMultilineText, cleanDisplayText } from './displaySanitize';
import { characterFor, displaySpeakerName } from './portrait/faceFrames';
import { modelWord } from './ModelDropdown';

function normalizeMarkdownForDisplay(text: string) {
  let out = cleanDisplayMultilineText(text);

  out = out
    .replace(/<\|channel\|>\s*thought\s*<\|channel\|>/gi, '')
    .replace(/<\|channel\|>\s*thought/gi, '')
    .replace(/<channel\|>\s*thought/gi, '')
    .replace(/<\|?channel\|?>/gi, '')
    .replace(/\bthought(?:thought)+\b/gi, '');

  out = out
    .split('\n')
    .map((line) => {
      if (/^\s*\|.*\|\s*$/.test(line)) return line;
      return line
        .replace(/:\s*(?=\*{1,3}\s*[A-Z])/g, ':\n\n')
        .replace(/\*{3}\s*(?=[A-Z])/g, '\n\n- ')
        .replace(/\*{2}\s*(?=[A-Z])/g, '\n- ')
        .replace(/\s-\s(?=[A-Z])/g, '\n- ')
        .replace(/([.!?])\s*(?=-\s|\*{1,3}\s*[A-Z])/g, '$1\n\n');
    })
    .join('\n');

  // Keep markdown legible without collapsing intentional breaks.
  out = out
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  return out;
}

type MarkdownRendererComponent = ComponentType<{ text: string }>;
type MarkdownState =
  | { status: 'idle' | 'loading' }
  | { status: 'ready'; Renderer: MarkdownRendererComponent }
  | { status: 'failed'; error: Error };
const INITIAL_MARKDOWN: MarkdownState = { status: 'idle' };

/** One demand-loaded formatter shared by its messages; rejection keeps text readable for this page's lifetime. */
export function createMarkdownText(importer: () => Promise<{ MarkdownRenderer: MarkdownRendererComponent }>) {
  let state: MarkdownState = INITIAL_MARKDOWN;
  const subscribers = new Set<() => void>();
  const snapshot = () => state;
  const serverSnapshot = () => INITIAL_MARKDOWN;
  const subscribe = (listener: () => void) => {
    subscribers.add(listener);
    return () => { subscribers.delete(listener); };
  };
  const publish = (next: MarkdownState) => {
    state = next;
    for (const listener of subscribers) listener();
  };
  const load = () => {
    if (state.status !== 'idle') return;
    publish({ status: 'loading' });
    void Promise.resolve().then(importer).then(
      ({ MarkdownRenderer }) => publish({ status: 'ready', Renderer: MarkdownRenderer }),
      (error: unknown) => publish({ status: 'failed', error: error instanceof Error ? error : new Error(String(error)) }),
    );
  };

  return function DeferredMarkdownText({ text }: { text: string }) {
    const normalized = useMemo(() => normalizeMarkdownForDisplay(text), [text]);
    const current = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
    useEffect(() => { if (normalized) load(); }, [normalized]);
    if (!normalized) return null;
    if (current.status === 'ready') return <current.Renderer text={normalized} />;
    return <span data-markdown-format="plain" data-markdown-state={current.status}
      style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
      title={current.status === 'failed' ? `Formatting unavailable: ${cleanDisplayText(current.error.message)}. Plain text is still shown; reload to retry formatting.` : undefined}
    >{normalized}</span>;
  };
}

export const MarkdownText = createMarkdownText(() => import('./MarkdownRenderer'));

export function speakerClass(speaker: string) {
  return speaker.toLowerCase().replace(/[^a-z0-9]+/g, '_');
}

export function speakerTag(line: TranscriptLine) {
  return cleanDisplayText(line.speaker).toUpperCase();
}

export function transcriptToVerbatimText(lines: TranscriptLine[]) {
  return lines
    .map((line) => `${speakerTag(line)}\n${cleanDisplayMultilineText(line.text, { preserveCrlf: true })}`)
    .join('\n\n');
}

export function transcriptMetadataText(vigil: VigilSession) {
  const character = characterFor(vigil.supportCharacter, vigil.characters);
  const model = cleanDisplayText(modelWord(vigil.llmModel)) || 'gateway default';
  const supportCharacter = cleanDisplayText(vigil.supportCharacter);
  const supportSpeaker = cleanDisplayText(displaySpeakerName(vigil.supportCharacter, vigil.characters));
  const supportFrequency = cleanDisplayText(character?.frequency ?? '') || 'unknown';
  const phase = cleanDisplayText(vigil.phase);
  return [
    'VULPINE VIGIL TRANSCRIPT',
    `copied_at: ${new Date().toISOString()}`,
    `model: ${model}`,
    `support_character: ${supportCharacter}`,
    `support_speaker: ${supportSpeaker}`,
    `support_frequency: ${supportFrequency}`,
    `phase: ${phase}`,
  ].join('\n');
}

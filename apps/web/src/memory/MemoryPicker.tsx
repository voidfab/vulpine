import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { hasLoneSurrogate } from '@voidfab/vulpine-voice-client';
import { cleanDisplayText } from '../displaySanitize';
import { hasUnsafeControlOrInvisible } from '../portrait/webpSidecar';
import type { VigilCharacterInfo } from '../services/gatewayClient';
import type { FaceSet } from '../portrait/faceFrames';
import { useModalScope } from '../useModalScope';
import './minimalMemory.css';

const SAFE_FACE_DATA_RE = /^data:image\/(?:png|jpeg|webp|gif|avif|svg\+xml)(?:;charset=utf-8)?(?:;base64)?,/i;
const SAFE_FACE_BLOB_RE = /^blob:https?:\/\//i;
const SAFE_FACE_SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+\-.]*:/;
const SAFE_FACE_HTTP_RE = /^https?:\/\/[^/]/i;
const SELECT_KEYS: ReadonlySet<string> = new Set(['Enter', ' ']);
const STEP_KEYS: ReadonlyMap<string, number> = new Map([
  ['ArrowDown', 1],
  ['ArrowRight', 1],
  ['ArrowUp', -1],
  ['ArrowLeft', -1],
]);
const BOUNDARY_KEYS: ReadonlyMap<string, (count: number) => number> = new Map<string, (count: number) => number>([
  ['Home', () => 0],
  ['End', (count: number) => count - 1],
]);

interface KeyNavParams {
  characters: readonly VigilCharacterInfo[];
  active: number;
  minimal: boolean;
  onMove: (next: number) => void;
  onSelect: (id: string) => void;
}

function sanitizeText(value: unknown): string {
  return typeof value === 'string' ? cleanDisplayText(value) : '';
}

function optionKey(id: unknown, index: number): string {
  return `${typeof id === 'string' ? id : ''}:${index}`;
}

function hasUnsafeUrlChars(url: string): boolean {
  return hasUnsafeControlOrInvisible(url) || hasLoneSurrogate(url);
}

function isCleanFaceUrlText(url: unknown): url is string {
  if (typeof url !== 'string' || url.length === 0 || url.trim() !== url) return false;
  return !hasUnsafeUrlChars(url);
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
  } catch {
    // REASON: malformed http(s) face URL fails closed to empty image source
    return false;
  }
}

function hasUnsafeRelativeUrl(url: string): boolean {
  return url.includes('\\') || url.includes('..') || url.startsWith('//');
}

function isAllowedDataOrBlobUrl(url: string): boolean {
  return SAFE_FACE_DATA_RE.test(url) || SAFE_FACE_BLOB_RE.test(url);
}

function safeSchemedOrRelativeUrl(url: string): string {
  if (hasUnsafeRelativeUrl(url)) return '';
  if (!SAFE_FACE_SCHEME_RE.test(url)) return url;
  return SAFE_FACE_HTTP_RE.test(url) && isSafeHttpUrl(url) ? url : '';
}

function safeFaceBaseUrl(url: unknown): string {
  if (!isCleanFaceUrlText(url)) return '';
  return isAllowedDataOrBlobUrl(url) ? url : safeSchemedOrRelativeUrl(url);
}

function resolveFaceBase(faceOf: (id: string) => FaceSet, id: string): string {
  if (typeof faceOf !== 'function') return '';
  try {
    const face = faceOf(id);
    return face && typeof face === 'object' ? safeFaceBaseUrl(face.base) : '';
  } catch {
    // REASON: throwing or malformed face resolver must not crash the persona picker
    return '';
  }
}

function clampOptionIndex(index: number, count: number): number {
  if (count <= 0) return -1;
  if (!Number.isFinite(index) || index < 0) return 0;
  return Math.min(Math.trunc(index), count - 1);
}

function resolveSelectedIndex(characters: readonly VigilCharacterInfo[], current: string): number {
  if (characters.length === 0) return -1;
  const found = characters.findIndex((character) => character.id === current);
  return found >= 0 ? found : 0;
}

function nextOptionIndex(key: string, current: number, count: number): number | null {
  if (count <= 0) return null;
  const boundary = BOUNDARY_KEYS.get(key);
  if (boundary) return boundary(count);
  const delta = STEP_KEYS.get(key);
  return delta === undefined ? null : clampOptionIndex(current + delta, count);
}

function shouldIgnoreKeyEvent(event: KeyboardEvent<HTMLDivElement>): boolean {
  const composing = Boolean(event.nativeEvent?.isComposing);
  return [event.defaultPrevented, event.altKey, event.ctrlKey, event.metaKey, composing].some(Boolean);
}

function safeFocusButton(button: HTMLButtonElement | null | undefined): void {
  if (!button || !button.isConnected || typeof button.focus !== 'function') return;
  try {
    button.focus();
  } catch {
    // REASON: detached or stubbed DOM controls may reject programmatic focus
  }
}

function safeScrollIntoView(button: HTMLButtonElement | null | undefined): void {
  if (!button || !button.isConnected || typeof button.scrollIntoView !== 'function') return;
  try {
    button.scrollIntoView({ block: 'nearest' });
  } catch {
    // REASON: stubbed or restricted scroll containers may reject scrollIntoView
  }
}

function focusOptionElement(option: HTMLButtonElement | null | undefined): void {
  safeFocusButton(option);
  safeScrollIntoView(option);
}

function focusMinimalCloseButton(dialog: HTMLElement | null): void {
  if (!dialog || !dialog.isConnected) return;
  safeFocusButton(dialog.querySelector<HTMLButtonElement>('[data-action="close"]'));
}

function scheduleFocusOption(
  optionRefs: RefObject<Array<HTMLButtonElement | null>>,
  index: number,
): () => void {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return () => {};
  let cancelled = false;
  const frame = window.requestAnimationFrame(() => {
    if (!cancelled) focusOptionElement(optionRefs.current[index]);
  });
  return () => {
    cancelled = true;
    if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(frame);
  };
}

function applyNavMove(event: KeyboardEvent<HTMLDivElement>, next: number, params: KeyNavParams): void {
  // Even at either end, navigation belongs to the list, not the surrounding page.
  if (params.minimal) event.preventDefault();
  if (next === params.active) return;
  event.preventDefault();
  params.onMove(next);
}

function activateCurrentOption(event: KeyboardEvent<HTMLDivElement>, params: KeyNavParams): void {
  event.preventDefault();
  if (event.repeat) return;
  const character = params.characters[params.active];
  if (character) params.onSelect(character.id);
}

function handleListboxKeyDown(event: KeyboardEvent<HTMLDivElement>, params: KeyNavParams): void {
  if (params.characters.length === 0 || shouldIgnoreKeyEvent(event)) return;
  const next = nextOptionIndex(event.key, params.active, params.characters.length);
  if (next !== null) {
    applyNavMove(event, next, params);
    return;
  }
  if (SELECT_KEYS.has(event.key)) activateCurrentOption(event, params);
}

function MinimalOptionButton({
  character,
  isCurrent,
  isActive,
  setRef,
  onFocus,
  onSelect,
}: {
  character: VigilCharacterInfo;
  isCurrent: boolean;
  isActive: boolean;
  setRef: (node: HTMLButtonElement | null) => void;
  onFocus: () => void;
  onSelect: () => void;
}) {
  return <button
    type="button"
    ref={setRef}
    role="option"
    aria-selected={isActive}
    tabIndex={isActive ? 0 : -1}
    className="minimalMemoryOption"
    onFocus={onFocus}
    onClick={onSelect}
  >
    <span className="minimalMemoryIdentity">
      <span className="minimalMemoryName">{sanitizeText(character.displayName)}</span>
      <span className="minimalMemoryMeta">{sanitizeText(character.id)}</span>
    </span>
    {isCurrent && <span className="minimalMemoryCurrent">Current</span>}
  </button>;
}

function LegacyOptionButton({
  character,
  faceBase,
  isCurrent,
  isActive,
  setRef,
  onFocus,
  onSelect,
}: {
  character: VigilCharacterInfo;
  faceBase: string;
  isCurrent: boolean;
  isActive: boolean;
  setRef: (node: HTMLButtonElement | null) => void;
  onFocus: () => void;
  onSelect: () => void;
}) {
  const frequency = sanitizeText(character.frequency);
  const className = `memoryRow memoryCard ${isCurrent ? 'selected' : ''} ${isActive ? 'active' : ''}`;
  return <button
    type="button"
    ref={setRef}
    role="option"
    aria-selected={isActive}
    className={className}
    onFocus={onFocus}
    onClick={onSelect}
  >
    <span className="memoryFace">{faceBase ? <img src={faceBase} alt="" /> : null}</span>
    <span className="memoryLine">
      <span className="memoryName">{sanitizeText(character.displayName)}</span>
      <span className="memoryMeta">{frequency || 'vigil'}</span>
    </span>
  </button>;
}

interface MemoryDialogBaseProps {
  dialogRef: RefObject<HTMLElement | null>;
  characters: readonly VigilCharacterInfo[];
  current: string;
  active: number;
  setOptionRef: (index: number, node: HTMLButtonElement | null) => void;
  onFocusIndex: (index: number) => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onSelect: (id: string) => void;
  onClose: () => void;
}

function MemoryOptionList({
  characters,
  current,
  active,
  faceOf,
  setOptionRef,
  onFocusIndex,
  onSelect,
}: Pick<MemoryDialogBaseProps, 'characters' | 'current' | 'active' | 'setOptionRef' | 'onFocusIndex' | 'onSelect'> & {
  faceOf?: (id: string) => FaceSet;
}) {
  return <>
    {characters.map((character, index) => {
      const common = {
        character,
        isCurrent: character.id === current,
        isActive: index === active,
        setRef: (node: HTMLButtonElement | null) => setOptionRef(index, node),
        onFocus: () => onFocusIndex(index),
        onSelect: () => onSelect(character.id),
      };
      const key = optionKey(character.id, index);
      return faceOf
        ? <LegacyOptionButton key={key} {...common} faceBase={resolveFaceBase(faceOf, character.id)} />
        : <MinimalOptionButton key={key} {...common} />;
    })}
  </>;
}

function MinimalMemoryDialog(props: MemoryDialogBaseProps & { hintId: string }) {
  const { dialogRef, hintId, characters, onKeyDown, onClose } = props;
  return <section ref={dialogRef} className="minimalMemoryOverlay" role="dialog" aria-modal="true" aria-label="Memory">
    <div className="minimalMemoryDialog">
      <header className="minimalMemoryHeader">
        <div><h2>Memory</h2><p>Choose a persona.</p></div>
        <button type="button" data-action="close" onClick={onClose}>Close</button>
      </header>
      <div className="minimalMemoryList" role="listbox" aria-label="Personas" aria-describedby={hintId} onKeyDown={onKeyDown}>
        <MemoryOptionList {...props} />
      </div>
      {characters.length === 0 && <p className="minimalMemoryEmpty">No personas available. They will appear when the gateway sends the catalog.</p>}
      <p className="minimalMemoryHint" id={hintId}>Use arrow keys to browse. Enter to choose. Escape to close.</p>
    </div>
  </section>;
}

function LegacyMemoryDialog(props: MemoryDialogBaseProps & { faceOf: (id: string) => FaceSet }) {
  const { dialogRef, characters, onKeyDown, onClose } = props;
  return <section ref={dialogRef} className="memoryOverlay" role="dialog" aria-modal="true" aria-label="Vigil memory">
    <div className="memoryModal">
      <header><h2>Memory</h2><button type="button" onClick={onClose}>close</button></header>
      <div className="memoryList memoryGrid" role="listbox" aria-label="Vigil memory list" onKeyDown={onKeyDown}>
        <MemoryOptionList {...props} />
        {characters.length === 0 && <p>No personas available. They will appear when the gateway sends the catalog.</p>}
      </div>
    </div>
  </section>;
}

/**
 * Vigil memory: every persona as a portrait card with its
 * frequency. Arrow keys step through stations (left/right and up/down),
 * Enter tunes, Escape closes. Escape is a window
 * listener, as on Operations and the transcript drawer, so it closes Memory
 * with no persona to focus too (offline, an empty list).
 */
export function MemoryPicker({ characters, current, faceOf, onCursor, onSelect, onClose, presentation = 'legacy' }: {
  characters: VigilCharacterInfo[];
  faceOf: (id: string) => FaceSet;
  current: string;
  onCursor: () => void;
  onSelect: (id: string) => void;
  onClose: () => void;
  /** Minimal has its own plain list; existing skins keep the portrait grid. */
  presentation?: 'minimal' | 'legacy';
}) {
  const minimal = presentation === 'minimal';
  const count = characters.length;
  const [active, setActive] = useState(() => (minimal ? Math.max(0, resolveSelectedIndex(characters, current)) : 0));
  const clampedActive = clampOptionIndex(active, count);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const dialogRef = useModalScope(onClose);
  const hintId = useId();

  useEffect(() => {
    optionRefs.current.length = characters.length;
    const selected = resolveSelectedIndex(characters, current);
    if (selected < 0) {
      setActive(0);
      // A catalog refresh can remove the focused option. Keep the empty dialog operable.
      if (minimal) focusMinimalCloseButton(dialogRef.current);
      return;
    }
    setActive(selected);
    return scheduleFocusOption(optionRefs, selected);
  }, [characters, current, minimal, dialogRef]);

  const setOptionRef = (index: number, node: HTMLButtonElement | null) => {
    optionRefs.current[index] = node;
  };

  const onMove = (next: number) => {
    onCursor();
    setActive(next);
    focusOptionElement(optionRefs.current[next]);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    handleListboxKeyDown(event, { characters, active: clampedActive, minimal, onMove, onSelect });
  };

  // Do not resolve faces or mount hidden images here: Minimal is a persona list,
  // not a restyled station grid. The catalog's labels and selection ids are untouched.
  if (minimal) {
    return <MinimalMemoryDialog
      dialogRef={dialogRef}
      hintId={hintId}
      characters={characters}
      current={current}
      active={clampedActive}
      setOptionRef={setOptionRef}
      onFocusIndex={setActive}
      onKeyDown={onKeyDown}
      onSelect={onSelect}
      onClose={onClose}
    />;
  }

  return <LegacyMemoryDialog
    dialogRef={dialogRef}
    characters={characters}
    current={current}
    active={clampedActive}
    faceOf={faceOf}
    setOptionRef={setOptionRef}
    onFocusIndex={setActive}
    onKeyDown={onKeyDown}
    onSelect={onSelect}
    onClose={onClose}
  />;
}

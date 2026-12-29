import { useLayoutEffect, useRef, useState } from 'react';

const scopes: HTMLElement[] = [];
const openerChains = new WeakMap<HTMLElement, readonly (HTMLElement | null)[]>();
const FOCUSABLE = 'button, a[href], input, select, textarea, summary, [tabindex], [contenteditable="true"]';

function getActiveHtmlElement(): HTMLElement | null {
  if (typeof document === 'undefined' || typeof HTMLElement === 'undefined') return null;
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

function safeFocus(element: HTMLElement | null | undefined): boolean {
  if (!element || !element.isConnected || typeof element.focus !== 'function') return false;
  try {
    element.focus({ preventScroll: true });
    return true;
  } catch {
    // REASON: detached or host-stubbed DOM elements may reject programmatic focus calls
    return false;
  }
}

function hasHiddenStyle(node: HTMLElement): boolean {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return false;
  try {
    const style = window.getComputedStyle(node);
    return style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse';
  } catch {
    // REASON: detached or foreign-document nodes may throw in getComputedStyle
    return false;
  }
}

function isHiddenNode(node: HTMLElement): boolean {
  if (node.hidden) return true;
  try {
    if (Reflect.get(node, 'inert') === true) return true;
  } catch {
    // REASON: hostile or stubbed DOM proxies must not crash visibility checks
    return true;
  }
  return hasHiddenStyle(node);
}

function isDisabledOrInertTarget(element: HTMLElement): boolean {
  try {
    return element.matches(':disabled, input[type="hidden"]') || element.closest('[hidden], [inert]') !== null;
  } catch {
    // REASON: malformed or stubbed DOM elements fail closed as non-focusable
    return true;
  }
}

function isVisibleInTree(element: HTMLElement, stopAt?: HTMLElement): boolean {
  if (!element.isConnected || isDisabledOrInertTarget(element)) return false;
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (isHiddenNode(node)) return false;
    if (stopAt && node === stopAt) break;
  }
  return true;
}

/** Recompute on every Tab: a different tab, a disabled control or streamed content can change the list. */
function tabStops(root: HTMLElement): HTMLElement[] {
  try {
    return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (element) => element.tabIndex >= 0 && isVisibleInTree(element, root),
    );
  } catch {
    // REASON: stubbed or torn-down roots degrade to container-only focus trapping
    return [];
  }
}

function pruneDisconnectedScopes(keep?: HTMLElement): void {
  for (let i = scopes.length - 1; i >= 0; i -= 1) {
    const scope = scopes[i];
    if (!scope || (scope !== keep && !scope.isConnected)) {
      scopes.splice(i, 1);
      if (scope) openerChains.delete(scope);
    }
  }
}

function removeScope(root: HTMLElement): void {
  for (let i = scopes.length - 1; i >= 0; i -= 1) {
    if (scopes[i] === root) scopes.splice(i, 1);
  }
}

function captureOpeners(): readonly (HTMLElement | null)[] {
  pruneDisconnectedScopes();
  const active = getActiveHtmlElement();
  const parent = scopes.at(-1);
  const inherited = parent ? openerChains.get(parent) ?? [] : [];
  const deduped = inherited.filter((el) => el !== null && el !== active);
  return [active, ...deduped];
}

function restoreTabIndex(root: HTMLElement, oldTabIndex: string | null): void {
  try {
    if (oldTabIndex === null) root.removeAttribute('tabindex');
    else root.setAttribute('tabindex', oldTabIndex);
  } catch {
    // REASON: detached or frozen DOM nodes must not abort modal scope teardown
  }
}

function focusInsideRoot(root: HTMLElement): void {
  const first = tabStops(root)[0] ?? root;
  if (!safeFocus(first) && first !== root) safeFocus(root);
}

function canRestoreOpener(
  opener: HTMLElement | null,
  closingRoot: HTMLElement,
  parent: HTMLElement | undefined,
): opener is HTMLElement {
  if (!opener || !opener.isConnected || closingRoot.contains(opener)) return false;
  if (typeof opener.focus !== 'function') return false;
  if (parent && !parent.contains(opener)) return false;
  return isVisibleInTree(opener, parent);
}

function findFallbackScope(): HTMLElement | undefined {
  for (let i = scopes.length - 1; i >= 0; i -= 1) {
    const scope = scopes[i];
    if (scope && scope.isConnected && isVisibleInTree(scope)) return scope;
  }
  return undefined;
}

function restoreOpenerFocus(openers: readonly (HTMLElement | null)[], closingRoot: HTMLElement): void {
  pruneDisconnectedScopes();
  const parent = findFallbackScope();
  const target = openers.find((opener) => canRestoreOpener(opener, closingRoot, parent)) ?? parent;
  if (target && !safeFocus(target) && parent && target !== parent) safeFocus(parent);
}

function hasKeyModifier(event: KeyboardEvent): boolean {
  return event.altKey || event.ctrlKey || event.metaKey;
}

function shouldWrapTab(
  root: HTMLElement,
  active: HTMLElement | null,
  first: HTMLElement,
  last: HTMLElement,
  shiftKey: boolean,
): boolean {
  if (!active || !root.contains(active) || active === root) return true;
  if (!isVisibleInTree(active, root)) return true;
  return shiftKey ? active === first : active === last;
}

function handleTabKey(event: KeyboardEvent, root: HTMLElement): void {
  if (hasKeyModifier(event)) return;
  const stops = tabStops(root);
  const first = stops[0] ?? root;
  const last = stops.at(-1) ?? root;
  if (!shouldWrapTab(root, getActiveHtmlElement(), first, last, event.shiftKey)) return;
  event.preventDefault();
  const next = event.shiftKey ? last : first;
  if (!safeFocus(next) && next !== root) safeFocus(root);
}

function handleEscapeKey(event: KeyboardEvent, onClose: () => void): void {
  if (hasKeyModifier(event)) return;
  event.preventDefault();
  event.stopPropagation();
  if (typeof onClose === 'function') onClose();
}

function detachListeners(
  onFocus: (event: FocusEvent) => void,
  onKey: (event: KeyboardEvent) => void,
): void {
  try {
    window.removeEventListener('focusin', onFocus, true);
  } catch {
    // REASON: listener teardown must continue even if window is torn down
  }
  try {
    window.removeEventListener('keydown', onKey);
  } catch {
    // REASON: listener teardown must continue even if window is torn down
  }
}

function mountModalScope(
  root: HTMLElement,
  openers: readonly (HTMLElement | null)[],
  closeRef: { current: () => void },
): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  pruneDisconnectedScopes(root);
  const oldTabIndex = root.getAttribute('tabindex');
  let active = true;
  let trapping = false;
  const isTopmost = () => {
    pruneDisconnectedScopes(root);
    return scopes.at(-1) === root;
  };
  const trapFocus = () => {
    if (trapping || !active || !root.isConnected) return;
    trapping = true;
    try {
      focusInsideRoot(root);
    } finally {
      trapping = false;
    }
  };
  const onFocus = (event: FocusEvent) => {
    if (isTopmost() && event.target instanceof Node && !root.contains(event.target)) trapFocus();
  };
  const onKey = (event: KeyboardEvent) => {
    if (!isTopmost() || event.defaultPrevented) return;
    if (event.key === 'Escape') handleEscapeKey(event, closeRef.current);
    else if (event.key === 'Tab') handleTabKey(event, root);
  };
  const cleanup = (restoreFocus: boolean) => {
    if (!active) return;
    active = false;
    const wasTopmost = isTopmost();
    try {
      detachListeners(onFocus, onKey);
    } finally {
      removeScope(root);
      openerChains.delete(root);
      restoreTabIndex(root, oldTabIndex);
      if (restoreFocus && wasTopmost) restoreOpenerFocus(openers, root);
    }
  };
  try {
    root.tabIndex = -1;
    removeScope(root);
    openerChains.set(root, openers);
    scopes.push(root);
    window.addEventListener('focusin', onFocus, true);
    window.addEventListener('keydown', onKey);
    if (!root.contains(getActiveHtmlElement())) trapFocus();
  } catch (error) {
    cleanup(false);
    throw error;
  }
  return () => cleanup(true);
}

/** Modal keyboard ownership, including nested overlays: focus in, cycle Tab, Escape only the topmost, focus back. */
export function useModalScope<T extends HTMLElement = HTMLElement>(onClose: () => void) {
  const ref = useRef<T | null>(null);
  const close = useRef(onClose);
  // Capture before commit, since a descendant's autoFocus can run before effects (e.g. a safe Cancel button).
  const [openers] = useState(captureOpeners);
  useLayoutEffect(() => { close.current = onClose; }, [onClose]);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    return mountModalScope(root, openers, close);
  }, [openers]);
  return ref;
}

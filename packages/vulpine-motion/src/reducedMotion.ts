// Reduced motion for every vulpine-motion component. Each one takes `reducedMotion?: boolean` and falls back to the
// live media query (a `change` listener, so flipping the OS setting stops a running effect). An app that keeps its own
// override (Vigil's `chrome.reducedMotionActive`) passes it; a static page passes nothing.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { hasLoneSurrogate } from "./clamp";

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export const matchMediaQuery = (query: string): MediaQueryList | null => {
  if (typeof query !== "string" || hasLoneSurrogate(query)) {
    return null;
  }
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return null;
  }
  try {
    return window.matchMedia(query) ?? null;
  } catch (err) {
    /* REASON: restricted or mocked window.matchMedia must degrade safely to null */
    void err;
    return null;
  }
};

export const mediaQueryMatches = (list: MediaQueryList | null): boolean => {
  if (!list || typeof list !== "object") return false;
  try {
    return list.matches === true;
  } catch (err) {
    /* REASON: restricted MediaQueryList.matches access must degrade safely to false */
    void err;
    return false;
  }
};

const safeUnsubscribe = (teardown: () => void): (() => void) => {
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    try {
      teardown();
    } catch (err) {
      /* REASON: listener teardown during unmount must never throw on restricted MediaQueryList mocks */
      void err;
    }
  };
};

const attachModernListener = (list: MediaQueryList, notify: () => void): (() => void) | null => {
  if (typeof list.addEventListener !== "function") return null;
  try {
    list.addEventListener("change", notify);
    return safeUnsubscribe(() => {
      if (typeof list.removeEventListener === "function") {
        list.removeEventListener("change", notify);
      }
    });
  } catch (err) {
    /* REASON: broken addEventListener implementations fall back to legacy addListener */
    void err;
    return null;
  }
};

const attachLegacyListener = (list: MediaQueryList, notify: () => void): (() => void) | null => {
  if (typeof list.addListener !== "function") return null;
  try {
    list.addListener(notify);
    return safeUnsubscribe(() => {
      if (typeof list.removeListener === "function") {
        list.removeListener(notify);
      }
    });
  } catch (err) {
    /* REASON: broken legacy addListener implementations degrade safely to no-op */
    void err;
    return null;
  }
};

export const subscribeMediaQuery = (query: string, notify: () => void): (() => void) => {
  if (typeof notify !== "function") return () => {};
  const list = matchMediaQuery(query);
  if (!list) return () => {};
  return attachModernListener(list, notify) ?? attachLegacyListener(list, notify) ?? (() => {});
};

const subscribe = (notify: () => void): (() => void) => subscribeMediaQuery(REDUCED_MOTION_QUERY, notify);

/** The OS setting right now; false where there is no window (server rendering) or no matchMedia. */
export const prefersReducedMotion = (): boolean => mediaQueryMatches(matchMediaQuery(REDUCED_MOTION_QUERY));

/** The effective setting: the caller's override when it gives one, else the live media query. */
export function useReducedMotion(override?: boolean): boolean {
  const live = useSyncExternalStore(subscribe, prefersReducedMotion, () => false);
  return typeof override === "boolean" ? override : live;
}

/** The same value in a ref, for animation loops that read it every frame without re-running their effect. */
export function useReducedMotionRef(override?: boolean): { readonly current: boolean } {
  const reduced = useReducedMotion(override);
  const ref = useRef(reduced);
  ref.current = reduced;
  useEffect(() => {
    ref.current = reduced;
  }, [reduced]);
  return ref;
}

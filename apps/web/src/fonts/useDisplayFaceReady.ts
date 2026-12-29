import { useEffect, useState } from 'react';

/** The display face as document.fonts names it (the family fonts/display.css declares; the size is only the API's required one). */
const DISPLAY_FONT = '16px "Michroma"';

/**
 * True once Michroma, the display face, has loaded, the one "the face is in" signal Vigil's pages
 * share (the showcase's bar). A page sets `data-display-ready` on its root while this is true, and
 * fonts/display.css then lifts its `.displayLift` headings to where the face's ink belongs (the number and its derivation
 * are in that sheet). False before the face loads, when no face loads (a fallback draws, never moved), and with no
 * font loading API.
 */
export function useDisplayFaceReady(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    const loader = document.fonts?.load;
    if (typeof loader !== 'function') return;
    void Promise.resolve()
      .then(() => loader.call(document.fonts, DISPLAY_FONT))
      .then(
        (faces) => {
          if (live && Array.isArray(faces) && faces.length > 0) setReady(true);
        },
        () => {
          // REASON: font load rejection leaves fallback font unshifted.
          return undefined;
        },
      );
    return () => {
      live = false;
    };
  }, []);
  return ready;
}

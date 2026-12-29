// The panel kit's drawer for `page.v1`, a named web page from the gateway's
// registry, in the card's own frame (header, well), the page in a sandboxed frame inside the well. The frame may run
// the page's scripts at the page's origin and nothing else: no top navigation, no popups, no forms (the sandbox is
// `PAGE_FRAME_SANDBOX`); it sends no referrer and is granted no device features. The page's sound is its own toggle,
// left to the user. Vigil and the Glyph draw it; a frontend that cannot host a web page gets the page's card instead.
//
// Hook-free like PanelCard: a registry calls it as a function, and a body that is not a page draws nothing (null).
// The well's frame is its own small component (`PageFrame`, which holds the load state): the page
// skeleton covers the frame until the page loads, and a page still not loaded after `PAGE_LOAD_TIMEOUT_MS` says so in
// the panel's words. The frame keeps its size throughout, so nothing jumps when the page appears.
import { useEffect, useState, type ReactElement } from 'react';
import { isPanelLook, PAGE_FRAME_SANDBOX, PAGE_LOAD_FAILED_WORDS, PAGE_LOAD_TIMEOUT_MS, pageSpecOf, type PanelLook } from '@voidfab/vulpine-voice-ui-state';

export type PanelPageProps = {
  /** The `page.v1` body; checked again here, so a frame never loads an address the contract would refuse. */
  spec: unknown;
  look?: PanelLook;
};

/** The page's host in words for the header ("weather.com"). */
function hostOf(url: string): string {
  const host = url.slice('https://'.length).split(/[/?#]/)[0] ?? '';
  return host.replace(/^www\./, '');
}

type PageLoad = 'loading' | 'loaded' | 'failed';

/**
 * Whether the page is on the origin this frontend is served from. The sandbox gives a page its own origin and its
 * scripts; on our own origin the two together would let it take the sandbox off, so such a page is not framed.
 */
function onOwnOrigin(url: string): boolean {
  const own = Reflect.get(globalThis, 'location')?.origin;
  try {
    return typeof own === 'string' && new URL(url).origin === own;
  } catch {
    // REASON: a URL that does not parse cannot be shown to be another origin's
    return true;
  }
}

// The host's timers, declared here so the kit does not depend on which library types them (a DOM or a Bun one).
declare function setTimeout(run: () => void, ms: number): unknown;
declare function clearTimeout(timer: unknown): void;

/** The sandboxed frame, under the page skeleton until it loads (or under the panel's words when it does not). */
function PageFrame({ url, title }: { url: string; title: string }): ReactElement {
  const [load, setLoad] = useState<{ url: string; state: PageLoad }>({ url, state: 'loading' });
  const state = load.url === url ? load.state : 'loading';
  useEffect(() => {
    setLoad((was) => (was.url === url ? was : { url, state: 'loading' }));
  }, [url]);
  useEffect(() => {
    if (state !== 'loading') return undefined;
    let active = true;
    const timer = setTimeout(() => {
      if (!active) return;
      setLoad((was) => (was.url === url && was.state === 'loaded' ? was : { url, state: 'failed' }));
    }, PAGE_LOAD_TIMEOUT_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [url, state]);
  return <div className="pnlPageStage" data-load={state} aria-busy={state === 'loading' ? true : undefined}>
    <iframe
      className="pnlPageFrame"
      src={url}
      title={title}
      sandbox={PAGE_FRAME_SANDBOX}
      referrerPolicy="no-referrer"
      allow=""
      loading="eager"
      onLoad={() => setLoad({ url, state: 'loaded' })}
      onError={() => setLoad({ url, state: 'failed' })}
    />
    {state === 'loading' ? <span className="pnlSkelPage pnlPageCover" aria-hidden="true" /> : null}
    {state === 'failed' ? <p className="pnlSkelWords pnlPageCover" role="status">{PAGE_LOAD_FAILED_WORDS}</p> : null}
  </div>;
}

/** A `page.v1` panel, or null for a body that is not a page or a page on this frontend's own origin. Named by its summary. */
export function PanelPage({ spec, look }: PanelPageProps): ReactElement | null {
  const page = pageSpecOf(spec);
  if (!page || onOwnOrigin(page.url)) return null;
  const safeLook = isPanelLook(look) ? look : undefined;
  return <article className="pnlCard pnlPage" data-kind="page.v1" data-page={page.name} data-panel-look={safeLook} aria-label={page.summary}>
    <span className="pnlBrackets" aria-hidden="true" />
    <header className="pnlHead">
      <div className="pnlTitles">
        <h3 className="pnlTitle">{page.title}</h3>
        <p className="pnlSubtitle">{hostOf(page.url)}</p>
      </div>
    </header>
    <div className="pnlWell pnlPageWell">
      <PageFrame url={page.url} title={page.title} />
    </div>
  </article>;
}

// A named web page in the render panel, DOM-free. The gateway fills the body
// from its own page registry (`[panels.pages]`); a frontend that hosts web pages draws it in a sandboxed frame (the
// kit's `PanelPage`), and checks the body again here so a frame never loads an address the contract would refuse.
import type { PageSpec } from './contract';
import { ownField } from './format';
import { hasUnsafeControl } from '../sanitizeText';

/** The render kind of a named web page. */
export const PAGE_KIND = 'page.v1';

/** The note on a page's card (the gateway's `PAGE_CARD_NOTE`): what a panel that cannot host a web page says. */
export const PAGE_CARD_NOTE = 'A web page; this panel cannot show web pages. It shows in Vigil and the Glyph.';

/**
 * The frame's sandbox: the page runs its own scripts at its own origin (it needs both to draw), and may do nothing
 * else: no top navigation, no popups, no forms, no downloads, no modals. Its sound is its own toggle, left to the user.
 */
export const PAGE_FRAME_SANDBOX = 'allow-scripts allow-same-origin';

/**
 * The page's frame shows the page panel's skeleton until the page loads; a page still not loaded
 * after this long says so in the panel's words (the Client Core's `PANEL_FAILED_WORDS.page`, the same sentence).
 */
export const PAGE_LOAD_TIMEOUT_MS = 12_000;
export const PAGE_LOAD_FAILED_WORDS = 'The page did not load.';

const NAME = /^[a-z][a-z0-9-]{0,39}$/;
const HOSTNAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/;
const PORT = /^[0-9]{1,5}$/;
const TAIL_BANNED = /["'<>`\\{}|^]/;

function hostPortOk(host: string): boolean {
  const colon = host.indexOf(':');
  if (colon === -1) return HOSTNAME.test(host);
  if (host.indexOf(':', colon + 1) !== -1) return false;
  const hostname = host.slice(0, colon);
  const portText = host.slice(colon + 1);
  if (!HOSTNAME.test(hostname) || !PORT.test(portText)) return false;
  const port = Number(portText);
  return port >= 1 && port <= 65535;
}

/** Whether `url` is a page URL the contract allows (`page_url_ok`): https, a plain host, printable ASCII after it. */
export function pageUrlOk(url: string): boolean {
  if (typeof url !== 'string' || url.length > 512 || !url.startsWith('https://')) return false;
  const rest = url.slice('https://'.length);
  const hostEnd = rest.search(/[/?#]/);
  const host = hostEnd === -1 ? rest : rest.slice(0, hostEnd);
  const tail = hostEnd === -1 ? '' : rest.slice(hostEnd);
  if (!hostPortOk(host)) return false;
  for (let i = 0; i < tail.length; i += 1) {
    const code = tail.charCodeAt(i);
    if (code <= 0x20 || code >= 0x7f) return false;
  }
  return !TAIL_BANNED.test(tail);
}

/** Plain text as a card's: 1..=max characters, not blank, no markup and no control character. */
function plain(value: unknown, max: number): value is string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > max || value.includes('<')) return false;
  return !hasUnsafeControl(value);
}

function isStrictPlainObject(data: unknown): data is object {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return false;
  const proto: unknown = Object.getPrototypeOf(data);
  return proto === Object.prototype || proto === null;
}

/** A `page.v1` body, checked closed (its four fields and no other), or null. */
export function pageSpecOf(data: unknown): PageSpec | null {
  if (!isStrictPlainObject(data)) return null;
  const keys = Object.keys(data);
  if (keys.length !== 4 || !['name', 'title', 'summary', 'url'].every((key) => keys.includes(key))) return null;
  const name = ownField(data, 'name');
  const title = ownField(data, 'title');
  const summary = ownField(data, 'summary');
  const url = ownField(data, 'url');
  if (typeof name !== 'string' || !NAME.test(name)) return null;
  if (!plain(title, 80) || !plain(summary, 160)) return null;
  if (typeof url !== 'string' || !pageUrlOk(url)) return null;
  return { name, title, summary, url };
}

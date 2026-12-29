// A card's `template.v1` block, DOM-free. The gateway compiles a curated template
// (catalog/panels/<name>/) with its typed data to one SVG per scheme; the kit draws the scheme its look asks for as an
// image (never inline markup: an <img> runs no script and loads nothing). A block whose drawing is missing or not one
// inert SVG is drawn as its line. The check restates the protocol's `template_svg_ok` (libs/gateway/gateway-protocol panel_card.rs).
import type { TemplateBlock, TemplateSvg } from './contract';
import { isPlainObj, ownField } from './format';
import { hasLoneSurrogate, stripLoneSurrogates } from '../sanitizeText';

/**
 * Block kinds a kit frontend draws but does not declare at hello by default: `template.v1` waits for the gateway's
 * `[panels] templates` flag, so the Glyph's and Vigil's hellos stay as they are until then.
 */
export const UNDECLARED_BY_DEFAULT: readonly string[] = ['template.v1'];

/** The protocol's bounds on a drawing (render_limits TEMPLATE_SVG_MAX and TEMPLATE_SIDE_MAX). */
const TEMPLATE_SVG_MAX = 384 * 1024;
const TEMPLATE_SIDE_MAX = 2000;

const BANNED = [
  '<script',
  '<foreignobject',
  '<iframe',
  '<image',
  '<feimage',
  '<object',
  '<embed',
  '<applet',
  '<meta',
  '<base',
  '<link',
  '<handler',
  '<listener',
  '<tref',
  '<animate',
  '<set',
  '<audio',
  '<video',
  '<!doctype',
  '<!entity',
  '<?xml-stylesheet',
  'javascript:',
  'vbscript:',
  'data:',
  '@import',
  'srcdoc',
  'formaction',
];

function hasDisallowedSvgControl(svg: string): boolean {
  if (hasLoneSurrogate(svg)) return true;
  for (let i = 0; i < svg.length; i += 1) {
    const code = svg.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function opensSvgElement(lower: string): boolean {
  let start = lower.trimStart();
  if (start.startsWith('<?xml')) {
    const end = start.indexOf('?>');
    if (end === -1) return false;
    start = start.slice(end + 2).trimStart();
  }
  return /^<svg[\s>/]/.test(start);
}

function hasExternalRef(lower: string, pattern: RegExp): boolean {
  for (const match of lower.matchAll(pattern)) {
    if (lower[(match.index ?? 0) + match[0].length] !== '#') return true;
  }
  return false;
}

/** One inert SVG: it opens an <svg>, carries no script, foreign object or handler, and links only inside itself. */
export function templateSvgOk(svg: string): boolean {
  if (typeof svg !== 'string' || svg.length === 0 || svg.length > TEMPLATE_SVG_MAX) return false;
  if (hasDisallowedSvgControl(svg)) return false;
  const lower = svg.toLowerCase();
  if (!opensSvgElement(lower)) return false;
  if (BANNED.some((needle) => lower.includes(needle))) return false;
  if (/(?:^|[^a-z0-9_-])on[a-z]+\s*=/.test(lower)) return false;
  return !hasExternalRef(lower, /url\s*\(\s*["']?/g) && !hasExternalRef(lower, /href\s*=\s*["']?/g);
}

/** The block's drawing when the gateway compiled one the kit may draw, else null (the block draws its line). */
export function templateDrawing(block: TemplateBlock): TemplateSvg | null {
  if (!isPlainObj(block)) return null;
  const svg = ownField(block, 'svg');
  if (!isPlainObj(svg)) return null;
  const dark = ownField(svg, 'dark');
  const light = ownField(svg, 'light');
  const width = ownField(svg, 'width');
  const height = ownField(svg, 'height');
  const side = (value: unknown): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= TEMPLATE_SIDE_MAX;
  if (
    typeof dark !== 'string' ||
    typeof light !== 'string' ||
    !templateSvgOk(dark) ||
    !templateSvgOk(light) ||
    !side(width) ||
    !side(height)
  ) {
    return null;
  }
  return { dark, light, width, height };
}

/** An SVG as an image source. */
export function svgDataUri(svg: string): string {
  const wellFormed = stripLoneSurrogates(svg, '\uFFFD');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(wellFormed)}`;
}

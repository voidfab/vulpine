// `template.v1`, a curated panel template's block. The gateway compiled the template with
// its data to one SVG per scheme; the kit draws both as images and the look shows one (porcelain the light drawing,
// every other look the dark one), so a look switch needs no new compile. An image runs no script and loads nothing.
// A block with no drawing the kit may draw throws here, and PanelCard draws its line instead.
import type { ReactElement } from 'react';
import { svgDataUri, templateDrawing, type TemplateBlock } from '@voidfab/vulpine-voice-ui-state';
import { sanitizeUiText } from '../../textSanitize';

export function drawTemplateBlock(block: TemplateBlock): ReactElement {
  const drawing = templateDrawing(block);
  if (!drawing) throw new Error('a template block needs its compiled drawing');
  const size = { width: drawing.width, height: drawing.height };
  const rawTemplate = Object.hasOwn(block, 'template') ? Reflect.get(block, 'template') : undefined;
  const rawText = Object.hasOwn(block, 'text') ? Reflect.get(block, 'text') : undefined;
  const template = typeof rawTemplate === 'string' ? sanitizeUiText(rawTemplate, true) : '';
  const alt = typeof rawText === 'string' ? sanitizeUiText(rawText, true) : '';
  return (
    <figure className="pnlTemplate" data-template={template} style={{ aspectRatio: `${drawing.width} / ${drawing.height}` }}>
      <img className="pnlTemplateArt" data-scheme="dark" src={svgDataUri(drawing.dark)} alt={alt} {...size} />
      <img className="pnlTemplateArt" data-scheme="light" src={svgDataUri(drawing.light)} alt="" aria-hidden="true" {...size} />
    </figure>
  );
}

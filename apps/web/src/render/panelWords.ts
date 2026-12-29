/** Plain frontend headings shared by current and historical panels; versioned wire kinds stay untouched. */
const KIND_WORDS: Readonly<Record<string, string>> = {
  'bar.v1': 'Bar chart', 'line.v1': 'Line chart', 'sparkline.v1': 'Trend',
  'table.v1': 'Table', 'heatmap.v1': 'Heatmap', 'card.v1': 'Card', 'page.v1': 'Web page',
};

export function renderKindWords(kind: string): string {
  return Object.hasOwn(KIND_WORDS, kind) ? KIND_WORDS[kind] : 'Panel';
}

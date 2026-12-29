# @voidfab/vulpine-voice-ui

React controls for a voice interface: connect and device controls, captions, a phase light, readiness pills,
confirmations, notices and a connections page. Beside them is the panel kit, which draws a `card.v1` panel (text,
tables, charts, a forecast, a timeline and more) in three looks: `graphite`, `field-kit` and `porcelain`.

```tsx
import { PanelCard } from '@voidfab/vulpine-voice-ui';
import '@voidfab/vulpine-voice-ui/panels.css';

export function Note() {
  return (
    <PanelCard
      look="porcelain"
      spec={{ title: 'Tests', summary: 'All tests passed.', blocks: [{ type: 'text.v1', text: 'All tests passed.' }] }}
    />
  );
}
```

React 18 or 19 is a peer dependency. The models come from `@voidfab/vulpine-voice-ui-state`, in this repository, and the
panel contract from [vulpine-protocol](https://github.com/voidfab/vulpine-protocol).

`bun test` runs the tests and `bun run typecheck:tsc` checks the types.

MIT OR Apache-2.0.

# @voidfab/vulpine-voice-ui-state

The view-model of a voice interface: plain functions from what a Vulpine gateway sends to what a screen should show.
There is no framework and no DOM in it, so a web page and a terminal can share it. It needs `@voidfab/vulpine-protocol`,
from [vulpine-protocol](https://github.com/voidfab/vulpine-protocol).

It covers the session's phase and levels, the gateway's notices in words, the confirm step before a write, the dialogs
an assistant asks, and the models behind `card.v1` panels.

```ts
import { deriveVoiceChrome } from '@voidfab/vulpine-voice-ui-state';

const chrome = deriveVoiceChrome({ session: 'listening', inputLevel: 0.4 });
chrome.presentation; // 'listening'
chrome.effectiveLevel; // 0.4
```

`bun test` runs the tests and `bun run typecheck:tsc` checks the types.

MIT OR Apache-2.0.

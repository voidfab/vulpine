# Vulpine

The apps of Vulpine, a voice assistant you host yourself. Today that is one app, Vigil, which runs in a browser, and
the three TypeScript packages it is built from.

Vigil is a client. It needs a Vulpine voice gateway to talk to, and the gateway is not public yet. Until it is, this
repository is for people who want to read the client, reuse its React packages, or look at the scripted showcase.

## What is inside

| Folder | Package | What it is |
| --- | --- | --- |
| [`apps/web`](apps/web/README.md) | `@voidfab/vulpine-vigil` | Vigil: talk to a gateway from a browser tab, read the conversation, see the panels it sends |
| [`packages/vulpine-voice-ui`](packages/vulpine-voice-ui/README.md) | `@voidfab/vulpine-voice-ui` | React controls for a voice interface, and the panel kit |
| [`packages/vulpine-voice-ui-state`](packages/vulpine-voice-ui-state/README.md) | `@voidfab/vulpine-voice-ui-state` | The view-model behind them, with no framework and no DOM |
| [`packages/vulpine-motion`](packages/vulpine-motion/README.md) | `@voidfab/vulpine-motion` | Four motion effects for React; it uses nothing else here |

The packages are TypeScript source. They are not on npm, and each `package.json` is marked private.

## Set up

You need [bun](https://bun.sh) 1.4.3 and a checkout of
[vulpine-protocol](https://github.com/voidfab/vulpine-protocol) in a folder named `vulpine-protocol` at the root of
this repository. It holds the protocol types and the gateway client, and bun reads both as workspaces.

```sh
git clone https://github.com/voidfab/vulpine.git
cd vulpine
git clone https://github.com/voidfab/vulpine-protocol.git
bun install
```

## See it run

The showcase plays a scripted call through every layout, with no gateway and no microphone:

```sh
cd apps/web
bun run dev
```

Open <http://localhost:5173/showcase.html>. The dev server listens on every network interface, not only on this
computer. [`apps/web/README.md`](apps/web/README.md) covers a test gateway and the settings for a real one.

## Test

```sh
(cd packages/vulpine-motion && bun test)
(cd packages/vulpine-voice-ui-state && bun test)
(cd packages/vulpine-voice-ui && bun test)
(cd apps/web && bun test && bun run typecheck:tsc)
```

The tests that compare screenshots are not here: they are tied to the maintainers' own machines.

## Not included

- The voice gateway, and the Mac, iPhone and terminal apps.
- A Live2D renderer. The one Vigil was written against carries Live2D's Cubism Framework, which has its own license,
  so `createLive2DStage` in `apps/web/src/live2d/pixiStage.ts` always refuses here.
- Interface sounds and portrait art, except a placeholder silhouette.

## Contributing

This repository is exported from the maintainers' own tree. Issues are welcome. A pull request is read there, and a
change that lands arrives here with the next export rather than as the commit you sent. Report a security problem on
the Security tab ("Report a vulnerability"), not in an issue.

## License

MIT ([LICENSE-MIT](LICENSE-MIT)) or Apache-2.0 ([LICENSE-APACHE](LICENSE-APACHE)), at your option. The fonts are under
the SIL Open Font License, and a few files adapt other people's work: see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

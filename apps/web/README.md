# Vigil

The browser client for a Vulpine voice gateway: talk to it from a tab, read the conversation, and see the panels it
sends. React and Vite. Set the repository up first, as the root [README](../../README.md) says.

## Try it without a gateway

The showcase plays a scripted call through every layout, with no gateway and no microphone:

```sh
cd apps/web
bun run dev
```

Open <http://localhost:5173/showcase.html>. The dev server listens on every network interface, not only on this
computer.

To see the live page connect, start the test gateway from the repository's root. It listens on this computer only and
stops after 15 minutes:

```sh
bun apps/web/tests/gatewayFixture.ts admit --port 52222 --origin http://127.0.0.1:5173
```

In another terminal, also from the root:

```sh
cd apps/web
VITE_VULPINE_GATEWAY_URL=ws://127.0.0.1:52222 bun run dev
```

Then open <http://127.0.0.1:5173>. The test gateway answers the connection. It does not listen, think or speak.

## Use it with a gateway

Vigil connects to `ws://127.0.0.1:28780` unless you name another address when you build or serve it:

| Variable | Meaning |
| --- | --- |
| `VITE_VULPINE_GATEWAY_URL` | The gateway's WebSocket address. |
| `VITE_VULPINE_VIGIL_PORTRAIT` | `portrait`, `clip`, `live2d`, `canvas` or `matrix`: which portrait the assistant gets. |
| `HTTPS=1` | Serve over TLS with a self-signed certificate. A phone's browser needs this before it allows the microphone. |
| `PORT` | The dev server's port. The default is 5173. |

`bun run build` in `apps/web` writes the static site to `dist`.

## Portraits and sounds

- `live2d` reads a Live2D model's files, expressions and mouth, and then shows a hint instead of the model: this
  repository ships no Live2D renderer.
- Interface sounds play from WAV files in `assets/sfx` at the repository's root, named for the sound they play, such as
  `se01_radio_select.wav`. `src/services/sfx.ts` lists the names. None ship.
- A placeholder silhouette stands in for the assistant.

## Browser agents

In a browser that offers `navigator.modelContext`, the page registers tools for that browser's agent. With them the agent
can send the assistant a message, speak text in a room and start a reading, as you can from the page. Other browsers
ignore them.

## Check it

`bun test` runs the tests and `bun run typecheck:tsc` checks the types.

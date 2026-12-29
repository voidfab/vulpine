import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';
// the extension: Vite's native config loader (its future default) resolves a relative import only with it
import { LAZY_OPTIMIZE_DEPS, VIGIL_PAGES } from './src/pages.ts';
// /live2d/ and Cubism Core from the operator's disk (VULPINE_VIGIL_LIVE2D_DIR, VULPINE_VIGIL_LIVE2D_CORE)
import { live2dServe } from './src/live2d/serve.ts';

// Same-origin proxy routes, none by default: the page reaches the gateway directly (VITE_VULPINE_GATEWAY_URL).
const wsProxy = {};

// Mobile browsers require a secure context for microphone access; run with
// `HTTPS=1 bun dev` to serve over self-signed TLS for phones on the LAN.
const useHttps = !!process.env.HTTPS;

// The build has the app and the showcase (/showcase.html: every frame on a
// scripted call, no gateway), so a served build answers the links into it. The pages are src/pages.ts's
// list, which the links read too. The app keeps its `index` name (its assets stay index-*); what the pages share
// lands in shared chunks.
const page = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const input = Object.fromEntries(Object.entries(VIGIL_PAGES).map(([name, file]) => [name, page(file)]));

export default defineConfig({
  plugins: [react(), live2dServe(), ...(useHttps ? [basicSsl()] : [])],
  optimizeDeps: { include: [...LAZY_OPTIMIZE_DEPS] },
  build: { rolldownOptions: { input } },
  server: { host: true, port: Number(process.env.PORT) || 5173, proxy: wsProxy },
  preview: { host: true, port: Number(process.env.PORT) || 4173, proxy: wsProxy },
});

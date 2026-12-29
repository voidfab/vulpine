// The pages a Vigil build ships, the one list vite.config.ts
// builds. The showcase is in it, so the build the gateway's host serves answers /showcase.html as
// a dev server does, and Diagnostics' link into it works there.

/** Each page's name in the build (its assets are named after it) and its HTML entry beside vite.config.ts. */
// The door page is the third: the page a browser opens to pair with a gateway's door.
// A browser on the gateway's own machine gets it from this build (a page on this machine is a secure context); the
// same built files are what a hosted https origin serves.
export const VIGIL_PAGES = { index: 'index.html', showcase: 'showcase.html', door: 'door.html' } as const;

/** Whether this origin serves /showcase.html: a dev server serves every page, and a build ships what VIGIL_PAGES lists. */
export const SHOWCASE_SERVED: boolean = Object.hasOwn(VIGIL_PAGES, 'showcase');

export const LAZY_OPTIMIZE_DEPS = [
  'react-markdown',
  'remark-gfm',
] as const;

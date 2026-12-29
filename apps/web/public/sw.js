// Vigil's service worker.
//
// The gateway sends a push with no body when a reply was cut off because this page's link went. The push says
// nothing, so this shows one fixed line; opening it brings Vigil back, and the page asks the reply back itself.
// Nothing is cached here and no request is handled: the page loads as it does without a worker.
const TAG = 'vigil-reply';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  // One notice at a time: a second push replaces the first.
  event.waitUntil(self.registration.showNotification('Vigil', {
    body: 'A reply is waiting.',
    tag: TAG,
    icon: '/vigil-icon.svg',
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = pages.find((page) => new URL(page.url).origin === self.location.origin);
    if (open) return open.focus();
    return self.clients.openWindow('/');
  })());
});

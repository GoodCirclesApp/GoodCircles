// The service worker is deliberately NOT registered, and sw.js is gone.
//
// It had been registering /sw.js since April, and /sw.js has been 404ing
// the whole time because it sat at the repo root and Vite only copies
// public/ into the build -- so every visitor got a failed registration in
// the console and no service worker. The 404 was doing us a favour.
//
// That worker was stale-while-revalidate over EVERY same-origin GET with a
// fixed cache name ('goodcircles-v1') that never changed. Two consequences
// if it had ever worked. A returning visitor would be served the cached
// index.html first, which points at hashed JS bundles that no longer exist
// after a deploy -- a white screen until a second reload, on a platform
// that deploys often. And /api GETs are same-origin and type 'basic', so
// order history, listings and payout figures would have been served from
// cache and refreshed afterwards: a member could be shown yesterday's money.
//
// Offline support is worth having, but it needs a worker that versions its
// cache per build, never caches /api, and uses network-first for the HTML.
// Until that exists, this unregisters anything a tester picked up earlier
// rather than leaving a stale worker installed on their machine.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.getRegistrations()
      .then(regs => regs.forEach(reg => reg.unregister()))
      .catch(() => {});
  });
}

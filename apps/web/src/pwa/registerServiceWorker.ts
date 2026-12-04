/**
 * Register the hand-written service worker (apps/web/public/sw.js).
 *
 * Browser-only and production-only: the dev server serves the app
 * without a worker, and unit tests / the build run in Node where
 * `navigator` and `serviceWorker` do not exist. Registration failure
 * (e.g. an insecure context) is logged, never fatal.
 */
export function registerServiceWorker(): void {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return;
  }
  if (!import.meta.env.PROD) {
    return;
  }
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
      console.warn("[pwa] Không đăng ký được service worker:", error);
    });
  });
}

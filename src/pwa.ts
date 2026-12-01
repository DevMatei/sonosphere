import { locale } from "./i18n";

export function registerPwa() {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  const register = () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch((error) => {
      console.error("Service worker registration failed:", error);
    });
    // a language change reloads the page, so this runs again with the new one
    navigator.serviceWorker.ready.then((reg) => reg.active?.postMessage({ offlineLocale: locale() }));
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      navigator.serviceWorker.controller?.postMessage({ offlineLocale: locale() });
    });
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}

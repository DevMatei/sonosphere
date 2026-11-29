import { useLayoutEffect, useRef } from "react";
import { useLocation } from "react-router-dom";

export function PageMetadata() {
  const { pathname, search } = useLocation();
  const query = /^\/search\/*$/i.test(pathname) ? new URLSearchParams(search).get("q") || "" : "";
  const previous = useRef({ pathname, query });
  useLayoutEffect(() => {
    const pathChanged = previous.current.pathname !== pathname;
    if (!pathChanged && previous.current.query === query) return;
    previous.current = { pathname, query };
    // The server renders SEO for direct visits. Don't carry that head to another route.
    document.head.querySelectorAll("[data-seo]").forEach((node) => node.remove());
    if (pathChanged) document.title = "Sonosphere";
  }, [pathname, query]);
  return null;
}

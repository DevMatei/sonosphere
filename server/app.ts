import { docMarkdown } from "./developer-docs";
import { readdir } from "node:fs/promises";
import { viewerOf } from "./auth/session";
import { me } from "./auth/service";
import { cacheAnonymousAtEdge } from "./edge-cache";
import { isStaff } from "./site/roles";
import { escape, pageSeo, seoContent, seoHead } from "./seo";
import { commonText, requestLocale } from "./i18n";
import { localizeGuestHome, SHELL_LABELS } from "./home-shell";
import { crawlerRoutes } from "./sitemap";
import { ICONS } from "./icons";
import { findByName } from "./users/repo";
import { TITLES } from "../shared/titles";
import { usernameRedirect } from "../shared/username-redirect";

type Asset = { body: ArrayBuffer; type: string; staff: boolean };
const DIST = "dist";
const FOREVER = "max-age=31536000, immutable";

async function load() {
  const names = await readdir(`${DIST}/assets`).catch(() => null);
  const page = Bun.file(`${DIST}/index.html`);
  if (!names || !(await page.exists())) throw new Error("dist/ is missing. Run `bun run build` first.");
  const manifest: { scripts: string[] } = await Bun.file(`${DIST}/staff.json`).json();
  const staffOnly = new Set(manifest.scripts);
  const assets = new Map<string, Asset>();
  for (const name of names) {
    const path = `assets/${name}`;
    const file = Bun.file(`${DIST}/${path}`);
    assets.set(`/${path}`, { body: await file.arrayBuffer(), type: file.type, staff: staffOnly.has(path) });
  }
  return { assets, html: await page.text(), guestHome: await Bun.file(`${DIST}/home.html`).text() };
}

const SCRIPTS = "'self' https://plausible.sonosphere.fm https://challenges.cloudflare.com";
const policy = (nonce: string) =>
  `script-src ${SCRIPTS} 'nonce-${nonce}'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`;

const escapeScript = (json: string) =>
  json.replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);

export async function appRoutes() {
  const { assets, html, guestHome } = await load();
  const missing = () => new Response("Not found", { status: 404 });

  // The authenticated shell embeds the viewer and must stay private.
  const shell = async (req: Request) => {
    const url = new URL(req.url);
    const doc = url.pathname.replace(/\/+$/, "").toLowerCase();
    if ((doc === "/developers" || doc === "/help") && req.headers.get("accept")?.includes("text/markdown")) {
      return docMarkdown(req, doc);
    }
    const match = /^\/user\/([^/]+)/.exec(url.pathname);
    if (match) {
      let name = "";
      try {
        name = decodeURIComponent(match[1]!);
      } catch {}
      const user = name ? await findByName(name) : null;
      const location = user ? usernameRedirect(url, user.username) : null;
      if (location)
        return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "no-store" } });
    }
    const [{ user: viewer, actor }, found] = await Promise.all([
      viewerOf(req).catch(() => ({ user: null, actor: null })),
      pageSeo(url),
    ]);
    const data = escapeScript(JSON.stringify({ user: viewer ? await me(viewer, actor) : null }));
    const scheme = viewer?.theme === "dark" || viewer?.theme === "light" ? ` data-scheme="${viewer.theme}"` : "";
    const home = /^\/+$/u.test(url.pathname);
    const publicHome = home && !viewer;
    const seo = home && viewer ? { ...found, title: TITLES.home } : found;
    const nonce = crypto.randomUUID().replaceAll("-", "");
    let page = publicHome ? guestHome : html;
    let pageLang = "en";
    if (publicHome) {
      const locale = requestLocale(req);
      pageLang = locale;
      const labels = {} as Record<keyof typeof SHELL_LABELS, string>;
      await Promise.all(
        (Object.keys(SHELL_LABELS) as (keyof typeof SHELL_LABELS)[]).map(async (key) => {
          labels[key] = escape(await commonText(locale, key));
        })
      );
      page = localizeGuestHome(page, labels);
    }
    page = page
      .replace('<html lang="en">', () => `<html lang="${pageLang}"${scheme}>`)
      .replace(/<title>[^<]*<\/title>/, () => seoHead(seo))
      .replace(/<div id=["']?root["']?>/, (root) => (publicHome ? root : root + seoContent(seo)))
      .replace("</head>", () => `<script>window.__ME=${data}</script></head>`)
      .replace(/<script(?=[\s>])/g, `<script nonce="${nonce}"`);
    const headers = new Headers({
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": policy(nonce),
      ...(home && {
        Link: "</api/home>; rel=preload; as=fetch; crossorigin=anonymous; fetchpriority=low, </api/site>; rel=preload; as=fetch; crossorigin=anonymous; fetchpriority=low",
      }),
      "Cache-Control": "private, no-cache",
      Vary: "Cookie, Authorization, Accept-Language, X-Locale",
    });
    const status = seo.status ?? 200;
    const artist = seo.schema?.["@type"] === "MusicGroup";
    if (!publicHome && !viewer && !actor && status === 200 && !url.search && artist)
      cacheAnonymousAtEdge(req, headers, 60);
    return new Response(page, { headers, status });
  };

  const metadata = async (req: Request) => {
    const target = new URL(req.url).searchParams.get("path") || "/";
    const url = new URL(req.url);
    const path = target.startsWith("/") ? new URL(url.origin + target) : new URL(url.origin);
    return new Response(seoHead(await pageSeo(path)), {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  };

  const asset = async (req: Request) => {
    const path = new URL(req.url).pathname;
    const found = assets.get(path);
    if (!found) return missing();
    if (!found.staff) {
      return new Response(found.body, {
        headers: {
          "Content-Type": found.type,
          "Cache-Control": path === "/assets/social-card.png" ? "public, max-age=86400" : `public, ${FOREVER}`,
        },
      });
    }
    const { actor: viewer } = await viewerOf(req);
    if (!viewer || !isStaff(viewer)) return missing();
    return new Response(found.body, {
      headers: { "Content-Type": found.type, "Cache-Control": `private, ${FOREVER}`, Vary: "Cookie" },
    });
  };

  const icons = Object.fromEntries(
    Object.keys(ICONS).map((path) => {
      const file = Bun.file(`${DIST}/icons${path}`);
      return [path, () => new Response(file, { headers: { "Cache-Control": "public, max-age=604800" } })];
    })
  );

  return { ...crawlerRoutes, ...icons, "/page-metadata": metadata, "/assets/*": asset, "/*": shell };
}

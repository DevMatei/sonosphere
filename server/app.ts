import { docMarkdown } from "./developer-docs";
import { readdir } from "node:fs/promises";
import { viewerOf } from "./auth/session";
import { cacheAnonymousAtEdge } from "./edge-cache";
import { revalidate } from "./etag";
import { isStaff } from "./site/roles";
import { escape, pageSeo, seoContent, seoHead } from "./seo";
import { commonText, requestLocale } from "./i18n";
import { localizeGuestHome, SHELL_LABELS } from "./home-shell";
import { crawlerRoutes } from "./sitemap";
import { ICONS } from "./icons";
import { isLocale, LOCALES, RTL, type Locale } from "../shared/i18n/core";
import type { ShellSession } from "../shared/auth";
import { findByName, type User } from "./users/repo";
import { TITLES } from "../shared/titles";
import { usernameRedirect } from "../shared/username-redirect";
import { IMPORT_WORKER_PATH } from "../shared/import-worker";
import { logger } from "../shared/log";
import { guidelinesShell } from "./guidelines";

type Asset = { file: ReturnType<typeof Bun.file>; staff: boolean; etag?: Promise<string | null> };
type Dist = { assets: Map<string, Asset>; html: string; guestHome: string };
type Seo = Awaited<ReturnType<typeof pageSeo>>;
const g = globalThis as { __spinDist?: Promise<Dist> };
const log = logger("app");
const DIST = "dist";
const FOREVER = "max-age=31536000, immutable";
const GUEST_HOME_TTL = 10_000;
const GUEST_NONCE = "__spin_guest_nonce__";
const HOME_PRELOAD =
  "</api/home>; rel=preload; as=fetch; crossorigin=anonymous; fetchpriority=low, </api/site>; rel=preload; as=fetch; crossorigin=anonymous; fetchpriority=low";
const SESSION_PRELOAD = "</api/me>; rel=preload; as=fetch; crossorigin=anonymous";

async function readDist(): Promise<Dist> {
  const names = await readdir(`${DIST}/assets`).catch(() => null);
  const page = Bun.file(`${DIST}/index.html`);
  if (!names || !(await page.exists())) throw new Error("dist/ is missing. Run `bun run build` first.");
  const manifest: { scripts: string[] } = await Bun.file(`${DIST}/staff.json`).json();
  const staffOnly = new Set(manifest.scripts);
  const assets = new Map<string, Asset>();
  for (const name of names) {
    const path = `assets/${name}`;
    const file = Bun.file(`${DIST}/${path}`);
    assets.set(`/${path}`, { file, staff: staffOnly.has(path) });
  }
  const [html, guestHome] = await Promise.all([page.text(), Bun.file(`${DIST}/home.html`).text()]);
  return { assets, html, guestHome };
}

function load() {
  return (g.__spinDist ??= readDist().catch((error) => {
    g.__spinDist = undefined;
    throw error;
  }));
}

async function assetEtag(file: Asset["file"]) {
  const stat = await file.stat().catch(() => null);
  return stat && `W/"${stat.size}-${stat.mtimeMs}"`;
}

const SCRIPTS = "'self' https://plausible.sonosphere.fm https://challenges.cloudflare.com";
const policy = (nonce: string) =>
  `script-src ${SCRIPTS} 'nonce-${nonce}'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`;

const GUEST_DATA = JSON.stringify({ user: null } satisfies ShellSession);

function compileShell(html: string, lang: Locale) {
  const dir = RTL.has(lang) ? ' dir="rtl"' : "";
  const parts = html.split(
    /(<html lang="en">|<title>[^<]*<\/title>|<div id=["']?root["']?>|<\/head>|<script(?=[\s>]))/g
  );
  return (scheme: string, head: string, content: string, data: string, nonce: string) => {
    const nonceAttr = ` nonce="${nonce}"`;
    return parts
      .map((part, index) => {
        if (index % 2 === 0) return part;
        switch (part) {
          case '<html lang="en">':
            return `<html lang="${lang}"${dir}${scheme}>`;
          case "</head>":
            return `<script${nonceAttr}>window.__ME=${data}</script></head>`;
          case "<script":
            return `<script${nonceAttr}`;
          default:
            return part.startsWith("<title>") ? head : part + content;
        }
      })
      .join("");
  };
}

export async function appRoutes() {
  const { assets, html, guestHome } = await load();
  const renderShell = compileShell(html, "en");
  const guidelines = await Bun.file(`${DIST}/guidelines.html`).text();
  const renderGuidelines = compileShell(guidelinesShell(html, guidelines), "en");
  const guestShells = new Map(
    await Promise.all(
      LOCALES.map(async (locale) => {
        const keys = Object.keys(SHELL_LABELS) as (keyof typeof SHELL_LABELS)[];
        const entries = await Promise.all(keys.map(async (key) => [key, escape(await commonText(locale, key))]));
        const labels = Object.fromEntries(entries) as Record<keyof typeof SHELL_LABELS, string>;
        return [locale, compileShell(localizeGuestHome(guestHome, labels), locale)] as const;
      })
    )
  );
  const missing = () => new Response("Not found", { status: 404 });
  // Guest home has no viewer data, so cache it per locale and swap in a fresh nonce per response.
  const guestPages = new Map<string, { at: number; html: string }>();
  const guestPage = (locale: Locale, seo: Seo) => {
    const cached = guestPages.get(locale);
    if (cached && Date.now() - cached.at < GUEST_HOME_TTL) return cached.html;
    const html = guestShells.get(locale)!("", seoHead(seo, GUEST_NONCE), "", GUEST_DATA, GUEST_NONCE);
    guestPages.set(locale, { at: Date.now(), html });
    return html;
  };

  // The authenticated shell embeds the viewer and must stay private.
  const shell = async (req: Request) => {
    const url = new URL(req.url);
    const doc = url.pathname.replace(/\/+$/, "").toLowerCase();
    const docs = doc === "/developers" || doc === "/help";
    if (docs && req.headers.get("accept")?.includes("text/markdown")) {
      return docMarkdown(req, doc, true);
    }
    if (doc === "/guidelines") {
      const nonce = crypto.randomUUID().replaceAll("-", "");
      const seo = await pageSeo(url, false);
      return new Response(renderGuidelines("", seoHead(seo, nonce), "", GUEST_DATA, nonce), {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": policy(nonce),
          "Cache-Control": "public, max-age=0, must-revalidate",
        },
      });
    }
    const match = /^\/user\/([^/]+)/.exec(url.pathname);
    let profile: User | null | undefined;
    if (match) {
      let name = "";
      try {
        name = decodeURIComponent(match[1]!);
      } catch (e) {
        log.debug("could not decode user path", { error: e });
      }
      profile = name ? await findByName(name) : null;
      const location = profile ? usernameRedirect(url, profile.username) : null;
      if (location)
        return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "no-store" } });
    }
    const { user: viewer, actor } = await viewerOf(req).catch(() => ({ user: null, actor: null }));
    const found = await pageSeo(url, !!viewer, profile);
    const data = viewer
      ? JSON.stringify({
          user: { id: viewer.id, locale: isLocale(viewer.locale) ? viewer.locale : "" },
        } satisfies ShellSession)
      : GUEST_DATA;
    const scheme = viewer?.theme === "dark" || viewer?.theme === "light" ? ` data-scheme="${viewer.theme}"` : "";
    const home = /^\/+$/u.test(url.pathname);
    const publicHome = home && !viewer;
    const seo = home && viewer ? { ...found, title: TITLES.home } : found;
    const nonce = crypto.randomUUID().replaceAll("-", "");
    const page = publicHome
      ? guestPage(requestLocale(req), found).replaceAll(GUEST_NONCE, nonce)
      : renderShell(scheme, seoHead(seo, nonce), seoContent(seo), data, nonce);
    const preload = [viewer && SESSION_PRELOAD, home && HOME_PRELOAD].filter(Boolean).join(", ");
    const headers = new Headers({
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": policy(nonce),
      ...(preload && { Link: preload }),
      "Cache-Control": "private, no-cache",
      Vary: `Cookie, Authorization, Accept-Language, X-Locale${docs ? ", Accept" : ""}`,
    });
    const status = seo.status ?? 200;
    const artist = seo.schema?.["@type"] === "MusicGroup";
    if (!publicHome && !viewer && !actor && status === 200 && !url.search && artist)
      cacheAnonymousAtEdge(req, headers, 60);
    return new Response(page, { headers, status });
  };

  const asset = async (req: Request) => {
    const path = new URL(req.url).pathname;
    const found = assets.get(path);
    if (!found) return missing();
    if (found.staff) {
      const { actor: viewer } = await viewerOf(req);
      if (!viewer || !isStaff(viewer)) return missing();
    }
    let lifetime = FOREVER;
    if (path === "/assets/social-card.png") lifetime = "max-age=86400";
    if (path === IMPORT_WORKER_PATH) lifetime = "no-cache";
    const { file } = found;
    const etag =
      lifetime === FOREVER
        ? await (found.etag ??= assetEtag(file).then((tag) => {
            if (!tag) found.etag = undefined;
            return tag;
          }))
        : await assetEtag(file);
    if (!etag) return missing();
    return revalidate(req, file, etag, {
      "Content-Type": file.type,
      "Cache-Control": `${found.staff ? "private" : "public"}, ${lifetime}`,
      ...(found.staff && { Vary: "Cookie" }),
    });
  };

  const icons = Object.fromEntries(
    Object.keys(ICONS).map((path) => {
      const file = Bun.file(`${DIST}/icons${path}`);
      return [path, () => new Response(file, { headers: { "Cache-Control": "public, max-age=604800" } })];
    })
  );

  const routeAssets = Bun.file(`${DIST}/route-assets.json`);
  return {
    ...crawlerRoutes,
    ...icons,
    "/route-assets.json": () => new Response(routeAssets, { headers: { "Cache-Control": "no-cache" } }),
    "/assets/*": asset,
    "/*": shell,
  };
}

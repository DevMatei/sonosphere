import en from "../shared/i18n/en";
import { acceptLanguage, type Locale, type Namespace, RTL } from "../shared/i18n/core";
import {
  type Block,
  catalogText,
  type DocKey,
  type DocPage,
  docPages,
  interpolate,
  isNested,
  type Item,
  type Span,
  API_REFERENCE_PATH,
  METHODS,
} from "../shared/docs";
import { SITE_URL } from "./mail";
import { absolute, escape, landing, seoHead } from "./seo";
import { revalidate, weakEtag } from "./etag";
import siteTheme from "../shared/site-theme.css" with { type: "text" };
import docTheme from "./developer-docs.css" with { type: "text" };

type Text = (key: DocKey) => string;
const english = catalogText("en", en);
const headers = (type: string) => ({
  "Content-Type": `${type}; charset=utf-8`,
  "Cache-Control": "public, max-age=3600",
});

function inline(span: Span, text: Text): string {
  if (typeof span === "string") return span;
  if (Array.isArray(span)) return span.map((part) => inline(part, text)).join("");
  if ("t" in span) return inline(interpolate(text(span.t), span.with), text);
  if ("code" in span) return `\`${span.code}\``;
  if ("b" in span) return `**${inline(span.b, text)}**`;
  if ("to" in span) return `[${inline(span.label, text)}](${absolute(span.to)})`;
  if ("href" in span) return `[${inline(span.label, text)}](${absolute(span.href)})`;
  return " > ";
}

function items(list: Item[], ordered: boolean, indent: string, text: Text): string[] {
  return list.flatMap((item, i) => {
    const marker = ordered ? `${i + 1}.` : "-";
    if (!isNested(item)) return [`${indent}${marker} ${inline(item, text)}`];
    const inner = `${indent}${" ".repeat(marker.length + 1)}`;
    return [`${indent}${marker} ${inline(item.text, text)}`, ...items(item.list, false, inner, text)];
  });
}

function block(b: Block, text: Text): string {
  if ("h2" in b) return `## ${inline(b.h2, text)}`;
  if ("p" in b) return inline(b.p, text);
  if ("pre" in b) return `\`\`\`${b.lang}\n${b.pre}\n\`\`\``;
  if ("ul" in b) return items(b.ul, false, "", text).join("\n");
  return items(b.ol, true, "", text).join("\n");
}

const markdown = (doc: DocPage, text: Text) =>
  [`# ${text(doc.title)}`, ...[...doc.body, ...doc.reference].map((b) => block(b, text))].join("\n\n") + "\n";

function inlineHtml(span: Span, text: Text): string {
  if (typeof span === "string") return escape(span);
  if (Array.isArray(span)) return span.map((part) => inlineHtml(part, text)).join("");
  if ("t" in span) return inlineHtml(interpolate(text(span.t), span.with), text);
  if ("code" in span) return `<code>${escape(span.code)}</code>`;
  if ("b" in span) return `<b>${inlineHtml(span.b, text)}</b>`;
  if ("to" in span) return `<a href="${escape(span.to)}">${inlineHtml(span.label, text)}</a>`;
  if ("href" in span) return `<a href="${escape(span.href)}">${inlineHtml(span.label, text)}</a>`;
  return " &gt; ";
}

function itemHtml(item: Item, text: Text): string {
  if (!isNested(item)) return `<li>${inlineHtml(item, text)}</li>`;
  return `<li>${inlineHtml(item.text, text)}<ul>${item.list.map((item) => itemHtml(item, text)).join("")}</ul></li>`;
}

function blockHtml(block: Block, text: Text): string {
  if ("h2" in block) return `<h2${block.id ? ` id="${escape(block.id)}"` : ""}>${inlineHtml(block.h2, text)}</h2>`;
  if ("p" in block) return `<p${block.note ? ' class="note"' : ""}>${inlineHtml(block.p, text)}</p>`;
  if ("pre" in block) return `<pre><code>${escape(block.pre)}</code></pre>`;
  if ("ul" in block) return `<ul>${block.ul.map((item) => itemHtml(item, text)).join("")}</ul>`;
  return `<ol>${block.ol.map((item) => itemHtml(item, text)).join("")}</ol>`;
}

async function documentText(locale: Locale) {
  const catalog: Record<string, Namespace> =
    locale === "en" ? en : (await import(`../shared/i18n/${locale}/index.ts`)).default;
  return catalogText(locale, catalog, en);
}

const pages = docPages(SITE_URL);
const rendered = new Map<string, Promise<{ body: string; etag: string }>>();

function renderedDoc(path: DocPage["path"], locale: Locale, format: "html" | "markdown") {
  const key = `${path}:${locale}:${format}`;
  const cached = rendered.get(key);
  if (cached) return cached;

  const page = documentText(locale)
    .then((text) => {
      const doc = pages.find((doc) => doc.path === path)!;
      const body = format === "html" ? documentHtml(doc, locale, text) : markdown(doc, text);
      return { body, etag: weakEtag(body) };
    })
    .catch((error: unknown) => {
      rendered.delete(key);
      throw error;
    });
  rendered.set(key, page);
  return page;
}

export async function docMarkdown(req: Request, path: DocPage["path"], negotiate = false) {
  const locale = acceptLanguage(req.headers.get("accept-language"));
  const { body, etag } = await renderedDoc(path, locale, "markdown");
  return revalidate(req, body, etag, {
    ...headers("text/markdown"),
    "Content-Language": locale,
    Link: `<${absolute(path)}>; rel="canonical"`,
    Vary: negotiate ? "Accept, Accept-Language" : "Accept-Language",
  });
}

function sidebar(doc: DocPage, text: Text) {
  const label = (key: DocKey) => escape(text(key));
  if (doc.path === "/help") {
    const anchors = doc.body.flatMap((block) =>
      "h2" in block && block.id ? [`<li><a href="#${escape(block.id)}">${inlineHtml(block.h2, text)}</a></li>`] : []
    );
    return `<h2>${label("dev.onThisPage")}</h2><ul>${anchors.join("")}</ul>
      <h2>${label("dev.developers")}</h2><ul><li><a href="/developers">${label("dev.apiDocumentation")}</a></li></ul>`;
  }
  const methods = METHODS.map(([group, list]) => {
    const items = list.map((method) => `<li><code>${escape(method)}</code></li>`).join("");
    return `<h3>${label(group)}</h3><ul>${items}</ul>`;
  });
  return `<h2>${label("dev.otherApis")}</h2><ul>
    <li><a href="#listenbrainz">${label("dev.otherApisLb")}</a></li>
    <li><a href="#public-now-playing">${label("dev.otherApisNp")}</a></li></ul>
    <h2>${label("dev.methods")}</h2>
    <p><a href="${API_REFERENCE_PATH}">${label("dev.methodsReference")}</a></p>${methods.join("")}`;
}

function documentHtml(doc: DocPage, locale: Locale, text: Text) {
  const path = doc.path;
  const title = text(doc.title);
  const head = seoHead({ title, description: landing[path][1], path, index: true }, "");
  const blocks = doc.body.map((block) => blockHtml(block, text)).join("\n");
  return `<!doctype html>
<html lang="${locale}" dir="${RTL.has(locale) ? "rtl" : "ltr"}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${head}
  <style>${siteTheme}${docTheme}</style>
</head>
<body>
  <header><a href="/">Sonosphere</a></header>
  <main>
    <h1>${escape(title)}</h1>
    <div class="docs-columns"><nav aria-label="${escape(text("dev.contents"))}">${sidebar(doc, text)}</nav><article>${blocks}</article></div>
  </main>
</body>
</html>`;
}

export async function docResponse(req: Request, path: DocPage["path"]) {
  if (req.headers.get("accept")?.includes("text/markdown")) return docMarkdown(req, path, true);
  const locale = acceptLanguage(req.headers.get("accept-language"));
  const { body, etag } = await renderedDoc(path, locale, "html");
  return revalidate(req, body, etag, {
    ...headers("text/html"),
    "Content-Language": locale,
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    Vary: "Accept, Accept-Language",
  });
}

export function llmsTxt() {
  const links = pages.map((doc) => `- [${english(doc.title)}](${absolute(`${doc.path}.md`)}): ${landing[doc.path][1]}`);
  const body = [
    "# Sonosphere",
    "> Sonosphere is a scrobbling service and music community. It exposes Last.fm-compatible and ListenBrainz-compatible APIs, plus public now-playing snapshots and streams.",
    "Every documentation page is available as Markdown by adding .md to its URL.",
    ["## Docs", ...links].join("\n"),
    [
      "## Optional",
      `- [Full documentation](${absolute("/llms-full.txt")}): Every documentation page in one file.`,
      `- [Applications](${absolute("/settings/applications")}): Create API keys, shared secrets and ListenBrainz tokens (login required).`,
    ].join("\n"),
  ];
  return new Response(body.join("\n\n") + "\n", { headers: headers("text/plain") });
}

function llmsFullTxt() {
  const body = pages.map((doc) => markdown(doc, english)).join("\n---\n\n");
  return new Response(body, { headers: headers("text/plain") });
}

export const docsRoutes = {
  "/help": (req: Request) => docResponse(req, "/help"),
  "/developers": (req: Request) => docResponse(req, "/developers"),
  "/llms.txt": llmsTxt,
  "/llms-full.txt": llmsFullTxt,
  "/developers.md": (req: Request) => docMarkdown(req, "/developers"),
  "/help.md": (req: Request) => docMarkdown(req, "/help"),
};

import { devDependencies } from "../package.json";
import { API_REFERENCE_PATH, OPENAPI_PATH } from "../shared/docs";
import dev from "../shared/i18n/en/dev";
import docs from "../shared/i18n/en/openapi";
import siteTheme from "../shared/site-theme.css" with { type: "text" };
import referenceTheme from "./api-reference.css" with { type: "text" };

export const scalarAsset = `scalar-${devDependencies["@scalar/api-reference"]}.js`;
const scriptPath = `${API_REFERENCE_PATH}/${scalarAsset}`;

export const scalarBundle = () =>
  Bun.file(new URL("./browser/standalone.js", import.meta.resolve("@scalar/api-reference")));

const init = `const root = document.documentElement;
try {
  const saved = localStorage.getItem("spin.theme");
  if (saved === "light" || saved === "dark") root.dataset.scheme = saved;
} catch (e) {
  console.debug("api reference: could not read the saved theme", e);
}
const failed = () => {
  document.getElementById("reference").hidden = true;
  document.getElementById("reference-failed").hidden = false;
};
document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("reference-retry").addEventListener("click", () => location.reload());
  if (typeof Scalar === "undefined") return failed();
  fetch("${OPENAPI_PATH}", { credentials: "omit" })
    .then((response) => {
      if (!response.ok) throw new Error("spec " + response.status);
      Scalar.createApiReference("#reference", {
        url: "${OPENAPI_PATH}",
        forceDarkModeState: root.dataset.scheme,
        documentDownloadType: "direct",
        showDeveloperTools: "never",
        agent: { disabled: true },
        persistAuth: false,
        customFetch: (input, init) => fetch(input, { ...init, credentials: "omit" }),
      });
    })
    .catch((e) => {
      console.error("api reference: could not load", e);
      failed();
    });
}, { once: true });`;
const scriptHash = new Bun.CryptoHasher("sha256").update(init).digest("base64");
const policy = [
  "default-src 'self'",
  `script-src 'self' 'sha256-${scriptHash}'`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const page = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${docs.title}</title>
    <script>${init}</script>
    <style>${siteTheme}${referenceTheme}</style>
    <script defer src="${scriptPath}"></script>
  </head>
  <body>
    <header class="scalar-site-header" data-scalar-scroll-header>
      <a href="/" class="scalar-site-brand">Sonosphere</a>
      <a href="/developers">${dev.developers}</a>
      <a href="${OPENAPI_PATH}">openapi.json</a>
    </header>
    <div id="reference"></div>
    <div id="reference-failed" class="reference-failed" role="alert" hidden>
      <p>${dev.referenceFailed}</p>
      <p><a href="${OPENAPI_PATH}">openapi.json</a> · <a href="/developers">${dev.apiDocumentation}</a></p>
      <button id="reference-retry" type="button">${dev.tryAgain}</button>
    </div>
  </body>
</html>`;

export function apiReferenceRoutes(production: boolean) {
  const bundle = production ? Bun.file(new URL(`../dist/${scalarAsset}`, import.meta.url)) : scalarBundle();
  const fonts = Object.fromEntries(
    ["source-sans-3", "radio-canada"].map((family) => {
      const filename = `${family}-latin-wght-normal.woff2`;
      const font = Bun.file(new URL(import.meta.resolve(`@fontsource-variable/${family}/files/${filename}`)));
      return [
        `${API_REFERENCE_PATH}/${filename}`,
        () => new Response(font, { headers: { "Cache-Control": "public, max-age=604800" } }),
      ];
    })
  );
  return {
    ...fonts,
    "/api-reference": () => new Response(null, { status: 308, headers: { Location: API_REFERENCE_PATH } }),
    [API_REFERENCE_PATH]: () =>
      new Response(page, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Language": "en",
          "Content-Security-Policy": policy,
          "Cache-Control": "no-cache",
        },
      }),
    [scriptPath]: () =>
      new Response(bundle, {
        headers: {
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": "public, max-age=31536000, immutable",
        },
      }),
  };
}

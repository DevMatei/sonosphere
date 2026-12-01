import { mkdtemp, rename } from "node:fs/promises";
import { rmSync } from "node:fs";
import { relative as relativePath, resolve } from "node:path";
import { execSync } from "node:child_process";
import tailwind from "bun-plugin-tailwind";
import { guestHomeShell } from "./home-shell";
import { STAFF_BUNDLE_MARK } from "../src/admin/index";
import { ICONS } from "../server/icons";
import { scalarAsset, scalarBundle } from "../server/api-reference";
import { IMPORT_WORKER_PATH } from "../shared/import-worker";
import { logger } from "../shared/log";
import { buildImportWorker } from "./import-worker";
import { renderToString } from "react-dom/server";
import { createElement } from "react";
import GuidelinesDocument from "../src/pages/guidelines-document";

const log = logger("build");

let gitSha = process.env.SENTRY_RELEASE || process.env.GIT_SHA || "unknown";
try {
  if (gitSha === "unknown") gitSha = execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
} catch (error) {
  log.warn("could not read git revision", { error });
}

const dist = "dist";
const staging = await mkdtemp(".dist-build-");
const out = `${staging}/next`;
const previous = `${staging}/previous`;
let keepPrevious = false;
using _cleanup = {
  [Symbol.dispose]() {
    if (!keepPrevious) rmSync(staging, { recursive: true, force: true });
  },
};
const result = await Bun.build({
  entrypoints: ["src/index.html"],
  outdir: out,
  target: "browser",
  splitting: true,
  minify: true,
  sourcemap: "none",
  metafile: true,
  publicPath: "/",
  naming: { entry: "[name].[ext]", chunk: "assets/[name]-[hash].[ext]", asset: "assets/[name]-[hash].[ext]" },
  define: { "process.env.NODE_ENV": '"production"', "process.env.SENTRY_RELEASE": JSON.stringify(gitSha) },
  plugins: [tailwind],
});

function die(message: string): never {
  throw new Error(message);
}

if (!result.success) {
  for (const entry of result.logs) log.error("bundle failed", { detail: entry });
  die("Build failed: the frontend bundle could not be generated.");
}

const relative = (path: string) => relativePath(resolve(out), path).replaceAll("\\", "/");
await Bun.write(`${out}${IMPORT_WORKER_PATH}`, await buildImportWorker(true));
await Bun.write(`${out}/guidelines.html`, renderToString(createElement(GuidelinesDocument)));

// Bun inlines every font subset into the stylesheet, which blocks the first paint; as files, a browser fetches only
// the subsets the page's text needs
const INLINE_FONT = /url\(data:font\/(woff2?);base64,([A-Za-z0-9+/=]+)\)/g;
const fontPaths = new Set<string>();
const stylesheets = result.outputs.filter((file) => file.path.endsWith(".css"));
for (const file of stylesheets) {
  const css = await file.text();
  const fonts: [string, Buffer][] = [];
  const rewritten = css.replace(INLINE_FONT, (_, ext: string, data: string) => {
    const bytes = Buffer.from(data, "base64");
    const name = `assets/font-${Bun.hash(bytes).toString(36)}.${ext}`;
    fonts.push([name, bytes]);
    return `url(/${name})`;
  });
  for (const [name, bytes] of fonts) {
    fontPaths.add(name);
    await Bun.write(`${out}/${name}`, bytes);
  }
  await Bun.write(file.path, rewritten);
}

type MetaOutput = {
  entryPoint?: string;
  inputs?: Record<string, unknown>;
  imports?: { path: string; kind?: string }[];
};
const outputName = (path: string) => {
  const name = path.replaceAll("\\", "/").replace(/^\.\//, "");
  return name.startsWith(`${out}/`) ? name.slice(out.length + 1) : name;
};
const metaOutputs = new Map<string, MetaOutput>();
for (const [path, output] of Object.entries(
  (result.metafile as { outputs?: Record<string, MetaOutput> } | undefined)?.outputs ?? {}
))
  metaOutputs.set(outputName(path), output);

// Staff entries and anything only they import. Vendor chunks shared with the public app stay public.
const staffOnly = new Set<string>();
for (const [name, output] of metaOutputs) {
  const entry = output.entryPoint ?? "";
  if (entry.startsWith("src/admin/") || /^shared\/i18n\/[^/]+\/(admin|catalog-admin)\.ts$/.test(entry))
    staffOnly.add(name);
}
const importers = new Map<string, Set<string>>();
for (const [name, output] of metaOutputs)
  for (const imported of output.imports ?? []) {
    const target = outputName(imported.path);
    importers.set(target, (importers.get(target) ?? new Set()).add(name));
  }
for (let grew = true; grew; ) {
  grew = false;
  for (const name of metaOutputs.keys()) {
    if (staffOnly.has(name)) continue;
    const from = importers.get(name);
    if (from?.size && [...from].every((source) => staffOnly.has(source))) {
      staffOnly.add(name);
      grew = true;
    }
  }
}

const staff: string[] = [];
const open: string[] = [];
for (const file of result.outputs) {
  const name = relative(file.path);
  if (!name.endsWith(".js")) continue;
  const isStaff = staffOnly.has(name) || (await file.text()).includes(STAFF_BUNDLE_MARK);
  (isStaff ? staff : open).push(name);
}

// staff code must not be in what everyone downloads: stop if that cannot be shown
if (!staff.length) die("Build failed: no file carries the staff portal mark, so it cannot be walled off.");
const html = await Bun.file(`${out}/index.html`).text();
const leaked = staff.filter((name) => html.includes(name));
if (leaked.length) die(`Build failed: the page loads staff-only files for everyone: ${leaked.join(", ")}`);

// the portal styles itself with utilities from the main stylesheet, so nothing loads a second one
const unloaded = result.outputs.map((f) => relative(f.path)).filter((n) => n.endsWith(".css") && !html.includes(n));
if (unloaded.length) die(`Build failed: nothing loads these stylesheets: ${unloaded.join(", ")}`);
const shell = /<!--app-shell-->[\s\S]*?<!--\/app-shell-->/;
if (!shell.test(html)) die("Build failed: the guest home shell is missing its insertion point.");
const appStylesheet = stylesheets.find((file) => html.includes(relative(file.path)));
if (!appStylesheet) die("Build failed: the guest home shell cannot find the app stylesheet.");
const css = await Bun.file(appStylesheet.path).text();
const faceRules = css.match(/@font-face\{[^}]*\}/g) ?? [];
const criticalFaces = [];
for (const family of ["source-sans-3", "radio-canada"]) {
  const font = await Bun.file(
    `node_modules/@fontsource-variable/${family}/files/${family}-latin-wght-normal.woff2`
  ).arrayBuffer();
  const path = `/assets/font-${Bun.hash(font).toString(36)}.woff2`;
  const face = faceRules.find((rule) => rule.includes(path));
  if (!face) die(`Build failed: missing Latin font face for ${family}.`);
  criticalFaces.push({ path, face });
}
const critical = await Promise.all([
  Bun.file("scripts/home-shell.css").text(),
  Bun.file("src/pages/music/home-hero.css").text(),
]);
const preload = criticalFaces.map(
  ({ path }) => `<link rel="preload" href="${path}" as="font" type="font/woff2" crossorigin>`
);
const styleLink = /<link rel="stylesheet"[^>]+>/;
const deferredStyle = `<link id="app-styles" media="print" `;
// a script rather than onload attributes, which the CSP blocks; the sheet may already be in by the time it runs
const showStyle = `<script>
{
  const link = document.getElementById("app-styles");
  const show = () => (link.media = "all");
  if (link.sheet) show();
  link.onload = show;
  link.onerror = show;
}
</script>`;
if (!styleLink.test(html)) die("Build failed: the guest home shell cannot find the app stylesheet.");
await Bun.write(
  `${out}/home.html`,
  html
    .replace(shell, () => guestHomeShell())
    .replace(
      styleLink,
      (link) =>
        `${preload.join("")}<style>${criticalFaces.map(({ face }) => face).join("")}${critical.join("")}</style>` +
        `${link.replace("<link ", deferredStyle)}${showStyle}<noscript>${link}</noscript>`
    )
);
await Bun.write(`${out}/staff.json`, JSON.stringify({ scripts: staff }));
const publicAssets = new Set(
  [...result.outputs.map((file) => relative(file.path)), ...fontPaths].filter(
    (name) => name.startsWith("assets/") && !staffOnly.has(name) && !staff.includes(name)
  )
);
const routeAssets: Record<string, string[]> = {};
for (const [name, output] of metaOutputs) {
  const entry = output.entryPoint?.match(/^src\/pages\/(.+)\.tsx?$/)?.[1];
  if (!entry || !name.endsWith(".js") || !publicAssets.has(name)) continue;
  const dependencies = new Set([name]);
  for (const dependency of dependencies) {
    for (const imported of metaOutputs.get(dependency)?.imports ?? []) {
      if (imported.kind !== "import-statement") continue;
      const target = outputName(imported.path);
      if (target.endsWith(".js") && publicAssets.has(target)) dependencies.add(target);
    }
  }
  routeAssets[entry] = [...dependencies].map((dependency) => `/${dependency}`);
}
if (!Object.keys(routeAssets).length) die("Build failed: no public route assets were found.");
await Bun.write(`${out}/route-assets.json`, JSON.stringify(routeAssets));
const assetConfig = { assets: [...publicAssets].sort().map((name) => `/${name}`) };
const sw = await Bun.file("src/sw.js").text();
const cacheVersion = Bun.hash(sw + JSON.stringify(assetConfig)).toString(36);
const offlineCopy = await Promise.all(
  [...new Bun.Glob("shared/i18n/*/common.ts").scanSync()].sort().map(async (path) => {
    const { default: common } = await import(`../${path.replaceAll("\\", "/")}`);
    return [path, common.tryAgain];
  })
);
const offlineVersion = Bun.hash((await Bun.file("server/pwa.ts").text()) + JSON.stringify(offlineCopy)).toString(36);
await Bun.write(
  `${out}/sw.js`,
  sw.replace("/* build asset manifest */ null", JSON.stringify({ ...assetConfig, cacheVersion, offlineVersion }))
);
await Bun.write(`${out}/manifest.webmanifest`, Bun.file("src/manifest.webmanifest"));
await Bun.write(`${out}/${scalarAsset}`, scalarBundle());
await Bun.write(`${out}/assets/social-card.png`, Bun.file("brand/social-card.png"));
for (const [to, from] of Object.entries(ICONS)) await Bun.write(`${out}/icons${to}`, Bun.file(from));

const size = (names: string[]) => {
  const bytes = names.reduce((n, f) => n + Bun.file(`${out}/${f}`).size, 0);
  return `${(bytes / 1024).toFixed(0)} KB`;
};
const sizes = { app: size(open), staffPortal: size(staff) };
let hadPrevious = false;
try {
  await rename(dist, previous);
  hadPrevious = true;
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}
try {
  await rename(out, dist);
} catch (error) {
  if (hadPrevious) {
    try {
      await rename(previous, dist);
    } catch (restoreError) {
      keepPrevious = true;
      throw new AggregateError([error, restoreError], `Could not replace dist or restore it from ${previous}`);
    }
  }
  throw error;
}
log.info("build finished", {
  files: result.outputs.length,
  ...sizes,
  staffFiles: staff.length,
});

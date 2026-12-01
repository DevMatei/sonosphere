import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Arrow,
  PlayIcon,
  LeftIcon,
  RightIcon,
  ChevronIcon,
  ChevDownIcon,
  HeartIcon,
  ThumbsUpIcon,
  ThumbsDownIcon,
  DiscordIcon,
  Spinner,
  arrowed,
} from "./icons";
import { t } from "./i18n";

test("icons render accessible Phosphor SVGs", () => {
  const $ = load(renderToStaticMarkup(<PlayIcon />));
  const svg = $("svg");
  expect(svg.attr("class")).toBe("ico");
  expect(svg.attr("aria-hidden")).toBe("true");
  expect(svg.attr("viewBox")).toBe("0 0 256 256");
  expect(svg.attr("fill")).toBe("currentColor");
  expect($("path").length).toBeGreaterThan(0);
});

test("shell icon imports do not retain unrelated icons", async () => {
  const result = await Bun.build({
    entrypoints: ["shell-icons"],
    target: "browser",
    minify: true,
    plugins: [
      {
        name: "shell-icons",
        setup(build) {
          build.onResolve({ filter: /^shell-icons$/ }, () => ({ path: "shell-icons", namespace: "shell" }));
          build.onLoad({ filter: /.*/, namespace: "shell" }, () => ({
            contents: `export { RightIcon, SearchIcon, CloseIcon } from ${JSON.stringify(import.meta.dir + "/icons.tsx")}`,
            loader: "tsx",
          }));
          build.onResolve({ filter: /^\.\/i18n$/ }, () => ({ path: "./i18n", external: true }));
        },
      },
    ],
  });
  expect(result.success).toBe(true);
  const output = await result.outputs[0].text();
  expect(output).toContain("RightIcon");
  expect(output).toContain("SearchIcon");
  expect(output).toContain("CloseIcon");
  const search = await Bun.file(
    new URL(import.meta.resolve("@phosphor-icons/core/bold/magnifying-glass-bold.svg"))
  ).text();
  const eyedropper = await Bun.file(
    new URL(import.meta.resolve("@phosphor-icons/core/bold/eyedropper-bold.svg"))
  ).text();
  expect(output).toContain(search.match(/<path[^>]*d="([^"]+)"/)![1]);
  expect(output).not.toContain(eyedropper.match(/<path[^>]*d="([^"]+)"/)![1]);
  expect(output).not.toContain("M20.317 4.3698");
});

test("directional icons flip in right-to-left layouts", () => {
  const left = load(renderToStaticMarkup(<LeftIcon />));
  const right = load(renderToStaticMarkup(<RightIcon />));
  const chevron = load(renderToStaticMarkup(<ChevronIcon />));
  expect(left("svg").attr("class")).toContain("flip-rtl");
  expect(right("svg").attr("class")).toContain("flip-rtl");
  expect(chevron("svg").attr("class")).toContain("flip-rtl");
  expect(load(renderToStaticMarkup(<ChevDownIcon />))("svg").attr("class")).not.toContain("flip-rtl");
});

test("stateful icons switch their filled variant", () => {
  const off = load(renderToStaticMarkup(<HeartIcon />)).html();
  const on = load(renderToStaticMarkup(<HeartIcon on />)).html();
  expect(on).not.toBe(off);
  expect(on).toContain("path");
  expect(load(renderToStaticMarkup(<ThumbsUpIcon />)).html()).not.toBe(
    load(renderToStaticMarkup(<ThumbsUpIcon on />)).html()
  );
  expect(load(renderToStaticMarkup(<ThumbsDownIcon />)).html()).not.toBe(
    load(renderToStaticMarkup(<ThumbsDownIcon on />)).html()
  );
});

test("the Discord mark is drawn inline", () => {
  const $ = load(renderToStaticMarkup(<DiscordIcon />));
  expect($("svg").attr("viewBox")).toBe("0 0 24 24");
  expect($("path").attr("d")).toStartWith("M20.317");
});

test("Arrow draws an icon with screen-reader text", () => {
  const $ = load(renderToStaticMarkup(<Arrow />));
  expect($("span.arrow").length).toBe(1);
  expect($("span.arrow svg").length).toBe(1);
  expect($("span.arrow").text()).toBe(t("common.arrowTo"));

  const custom = load(renderToStaticMarkup(<Arrow say="becomes" />));
  expect(custom("span.arrow").text()).toBe("becomes");
});

test("arrowed only rewrites strings containing the separator", () => {
  expect(arrowed(null)).toBeNull();
  expect(arrowed("plain label")).toBe("plain label");
  expect(arrowed("")).toBe("");

  const $ = load(renderToStaticMarkup(<div>{arrowed("old → new → final")}</div>));
  expect($("div").text()).toBe("oldtonewtofinal");
  expect($("span.arrow").length).toBe(2);
  expect($("div").text()).not.toContain("→");
});

test("Spinner exposes a status and an optional page class", () => {
  const normal = load(renderToStaticMarkup(<Spinner />));
  expect(normal(".spinner").attr("role")).toBe("status");
  expect(normal(".spinner").attr("aria-label")).toBe(t("common.loading"));
  expect(normal(".spinner").hasClass("page-spinner")).toBe(false);

  const page = load(renderToStaticMarkup(<Spinner page />));
  expect(page(".spinner").hasClass("page-spinner")).toBe(true);
});

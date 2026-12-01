import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToString } from "react-dom/server";
import GuidelinesDocument from "../src/pages/guidelines-document";
import { guidelinesShell } from "./guidelines";

const template =
  '<html lang="en"><body><div id="root"><!--app-shell--><header>Loading</header><!--/app-shell--></div></body></html>';
const document = renderToString(<GuidelinesDocument />);

test("guidelines replaces the loading shell with the exact hydration document", () => {
  const html = guidelinesShell(template, document);
  const $ = load(html);
  expect($("#root").attr("data-ssr")).toBe("guidelines");
  expect(html).toContain(renderToString(<GuidelinesDocument />));
  expect($(".legal").attr("lang")).toBe("en");
  expect($("h1").text()).toBe("Community Guidelines");
  expect($("h2")).toHaveLength(11);
  expect($("a[href='/terms']")).toHaveLength(2);
  expect(html).not.toContain("Loading");
});

test("guidelines fails closed when its insertion point is missing", () => {
  expect(() => guidelinesShell('<div id="root"></div>', document)).toThrow("insertion point");
  expect(() => guidelinesShell("<!--app-shell--><!--/app-shell-->", document)).toThrow("insertion point");
});

test("the server document never imports browser startup, global i18n or database modules", async () => {
  const result = await Bun.build({
    entrypoints: ["src/pages/guidelines-document.tsx"],
    target: "bun",
    metafile: true,
  });
  expect(result.success).toBe(true);
  const inputs = Object.keys(result.metafile!.inputs);
  for (const forbidden of ["src/main.tsx", "src/i18n.tsx", "src/lib.ts", "server/db/client.ts"]) {
    expect(inputs).not.toContain(forbidden);
  }
});

test("the runtime guidelines helper needs no frontend files or React packages", async () => {
  const result = await Bun.build({
    entrypoints: ["server/guidelines.tsx"],
    target: "bun",
    packages: "external",
    metafile: true,
  });
  expect(result.success).toBe(true);
  expect(Object.keys(result.metafile!.inputs)).toEqual(["server/guidelines.tsx"]);
  const output = await result.outputs[0].text();
  expect(output).not.toContain("react");
  expect(output).not.toContain("../src/");
});

test("the English document hydrates without replacing SSR nodes or recovering errors", async () => {
  const { parseHTML } = require("linkedom");
  const { window } = parseHTML(guidelinesShell(template, document));
  window.document.normalize();
  const keys = ["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT"] as const;
  const originals = keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  const values = [window, window.document, { languages: ["ar", "de"] }, true];
  keys.forEach((key, index) => Object.defineProperty(globalThis, key, { configurable: true, value: values[index] }));
  const { act } = await import("react");
  const { hydrateRoot } = await import("react-dom/client");
  const container = window.document.getElementById("root");
  const heading = container.querySelector("h1");
  const errors: unknown[] = [];
  let root: ReturnType<typeof hydrateRoot> | undefined;
  try {
    await act(async () => {
      root = hydrateRoot(container, <GuidelinesDocument />, { onRecoverableError: (error) => errors.push(error) });
    });
    expect(errors).toEqual([]);
    expect(container.querySelector("h1")).toBe(heading);
    expect(heading.textContent).toBe("Community Guidelines");
  } finally {
    await act(async () => root?.unmount());
    keys.forEach((key, index) => {
      const descriptor = originals[index];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
});

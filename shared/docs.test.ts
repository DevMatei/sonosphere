import { expect, test } from "bun:test";
import {
  catalogText,
  developerDocs,
  docPages,
  helpDocs,
  interpolate,
  isNested,
  METHODS,
  type DocPage,
  type Item,
} from "./docs";

const ORIGIN = "https://music.test";

const codeSpans = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap(codeSpans);
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  return [...(typeof record.code === "string" ? [record.code] : []), ...Object.values(record).flatMap(codeSpans)];
};

const listItems = (doc: DocPage): Item[] =>
  doc.body.flatMap((block) => ("ul" in block ? block.ul : "ol" in block ? block.ol : []));

const headingIds = (doc: DocPage): string[] =>
  doc.body.flatMap((block) => ("h2" in block && block.id ? [block.id] : []));

test("recognises nested list items but not spans", () => {
  expect(isNested({ text: "Fields", list: [] })).toBe(true);
  expect(isNested({ text: "Fields", list: ["value"] })).toBe(true);
  expect(isNested("text")).toBe(false);
  expect(isNested([])).toBe(false);
  expect(isNested({ t: "dev.helpIntro" })).toBe(false);
  expect(isNested({ code: "value" })).toBe(false);
});

test("returns the template untouched without params", () => {
  expect(interpolate("Open {applications}")).toEqual(["Open {applications}"]);
});

test("splits around placeholders and substitutes spans", () => {
  expect(interpolate("Open {a} and {b}", { a: { code: "A" }, b: "B" })).toEqual([
    "Open ",
    { code: "A" },
    " and ",
    "B",
    "",
  ]);
});

test("keeps unknown placeholders literally", () => {
  expect(interpolate("{known} {missing}", { known: "value" })).toEqual(["", "value", " ", "{missing}", ""]);
});

test("handles adjacent placeholders and an empty template", () => {
  expect(interpolate("{a}{b}", { a: "A", b: "B" })).toEqual(["", "A", "", "B", ""]);
  expect(interpolate("", { a: "A" })).toEqual([""]);
});

test("leaves placeholders with non-word names alone", () => {
  expect(interpolate("{a-b} {a b}", { "a-b": "value" })).toEqual(["{a-b} {a b}"]);
});

test("reads documentation text from the active catalog", () => {
  const text = catalogText("de", { common: { titleHome: "Startseite" } });
  expect(text("common.titleHome")).toBe("Startseite");
});

test("falls back to English and then to the key itself", () => {
  const fallback = { common: { titleHome: "Home", last7Days: "Last 7 days" } };
  const text = catalogText("de", { common: { titleHome: "Startseite" } }, fallback);
  expect(text("common.titleHome")).toBe("Startseite");
  expect(text("common.last7Days")).toBe("Last 7 days");
  expect(text("common.titleGuestHome")).toBe("common.titleGuestHome");
  expect(catalogText("de", {})("common.titleHome")).toBe("common.titleHome");
});

test("uses the locale's plural form for plural entries", () => {
  const text = catalogText("ru", {
    common: { days: { one: "{count} день", few: "{count} дня", many: "{count} дней", other: "" } },
  });
  expect(text("common.days")).toBe("{count} дней");
});

test("describes the developer page for the given origin", () => {
  const doc = developerDocs(ORIGIN);
  expect(doc.path).toBe("/developers");
  expect(doc.title).toBe("dev.apiHeading");
  expect(doc.body.length).toBeGreaterThan(0);
  expect(doc.reference.length).toBeGreaterThan(0);
  const codes = codeSpans(doc.body);
  expect(codes).toContain(`${ORIGIN}/2.0/`);
  expect(codes).toContain(`${ORIGIN}/1/`);
  expect(codes).toContain(`${ORIGIN}/relay/RELAY_TOKEN/1/`);
  expect(JSON.stringify(doc.body)).toContain(`${ORIGIN}/api/user/nowplaying/stream`);
});

test("gives the developer page unique section anchors", () => {
  const ids = headingIds(developerDocs(ORIGIN));
  expect(ids).toContain("listenbrainz");
  expect(ids).toContain("public-now-playing");
  expect(new Set(ids).size).toBe(ids.length);
});

test("describes the help page with nested setup steps", () => {
  const doc = helpDocs(ORIGIN);
  expect(doc.path).toBe("/help");
  expect(doc.title).toBe("dev.helpHeading");
  expect(doc.body.length).toBeGreaterThan(0);
  expect(doc.reference).toEqual([]);
  const items = listItems(doc);
  expect(items.some(isNested)).toBe(true);
  const codes = codeSpans(doc.body);
  expect(codes).toContain(`${ORIGIN}/2.0/`);
  expect(codes).toContain(`${ORIGIN}/1/`);
  expect(codes).toContain("panoScrobbler");
});

test("gives the help page unique section anchors", () => {
  const ids = headingIds(helpDocs(ORIGIN));
  expect(ids).toContain("spotify");
  expect(ids).toContain("listenbrainz");
  expect(ids).toContain("manual");
  expect(new Set(ids).size).toBe(ids.length);
});

test("returns both documentation pages in navigation order", () => {
  const pages = docPages(ORIGIN);
  expect(pages.map((page) => page.path)).toEqual(["/developers", "/help"]);
  expect(pages.map((page) => page.title)).toEqual(["dev.apiHeading", "dev.helpHeading"]);
});

test("groups unique API methods under translation keys", () => {
  expect(METHODS.length).toBeGreaterThan(0);
  const names = METHODS.flatMap(([, methods]) => methods);
  expect(new Set(names).size).toBe(names.length);
  for (const [group, methods] of METHODS) {
    expect(group).toStartWith("dev.group");
    expect(methods.length).toBeGreaterThan(0);
    for (const method of methods) expect(method).toMatch(/^[a-z]+\.[a-zA-Z.]+$/);
  }
});

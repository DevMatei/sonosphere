import { expect, test } from "bun:test";
import { BARE_URL, inline, line } from "./md-parse";

test("plain text stays a single text node", () => {
  expect(inline("hello world")).toEqual([{ t: "text", s: "hello world" }]);
  expect(inline("")).toEqual([]);
});

test("inline markup nests and keeps the surrounding text", () => {
  expect(inline("a **bold _and italic_** b")).toEqual([
    { t: "text", s: "a " },
    {
      t: "b",
      mark: "**",
      kids: [
        { t: "text", s: "bold " },
        { t: "i", mark: "_", kids: [{ t: "text", s: "and italic" }] },
      ],
    },
    { t: "text", s: " b" },
  ]);
});

test("recognizes code, underline and strikethrough", () => {
  expect(inline("`code` __under__ ~~gone~~")).toEqual([
    { t: "code", s: "code" },
    { t: "text", s: " " },
    { t: "u", mark: "__", kids: [{ t: "text", s: "under" }] },
    { t: "text", s: " " },
    { t: "s", mark: "~~", kids: [{ t: "text", s: "gone" }] },
  ]);
});

test("does not italicize underscores inside words", () => {
  expect(inline("snake_case_name")).toEqual([{ t: "text", s: "snake_case_name" }]);
  expect(inline("a _real_ emphasis")).toEqual([
    { t: "text", s: "a " },
    { t: "i", mark: "_", kids: [{ t: "text", s: "real" }] },
    { t: "text", s: " emphasis" },
  ]);
});

test("parses markdown links and leaves malformed links as text", () => {
  expect(inline("[Sonosphere](https://sonosphere.fm/about)")).toEqual([
    { t: "link", kids: [{ t: "text", s: "Sonosphere" }], url: "https://sonosphere.fm/about" },
  ]);
  expect(inline("[broken](/relative)")).toEqual([{ t: "text", s: "[broken](/relative)" }]);
  expect(inline("**unclosed")).toEqual([{ t: "text", s: "**unclosed" }]);
});

test("bare URLs stop before trailing punctuation", () => {
  expect(inline("see https://example.com/a?b=1, then")).toEqual([
    { t: "text", s: "see " },
    { t: "auto", url: "https://example.com/a?b=1" },
    { t: "text", s: ", then" },
  ]);
  expect(BARE_URL.test("https://example.com")).toBe(true);
  expect(BARE_URL.test("ftp://example.com")).toBe(false);
});

test("splits lines into headings, quotes, lists and paragraphs", () => {
  expect(line("   ")).toEqual({ kind: "blank" });
  expect(line("## Title")).toEqual({ kind: "h", level: 2, mark: "## ", text: "Title" });
  expect(line("### Three")).toEqual({ kind: "h", level: 3, mark: "### ", text: "Three" });
  expect(line("#### Four")).toEqual({ kind: "p", text: "#### Four" });
  expect(line("> quoted")).toEqual({ kind: "quote", mark: "> ", text: "quoted" });
  expect(line("  - item")).toEqual({ kind: "ul", mark: "  - ", text: "item" });
  expect(line("* bullet")).toEqual({ kind: "ul", mark: "* ", text: "bullet" });
  expect(line("12) numbered")).toEqual({ kind: "ol", mark: "12) ", text: "numbered" });
  expect(line("1. numbered")).toEqual({ kind: "ol", mark: "1. ", text: "numbered" });
  expect(line("plain paragraph")).toEqual({ kind: "p", text: "plain paragraph" });
});

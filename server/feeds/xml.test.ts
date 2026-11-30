import { expect, test } from "bun:test";
import { rss } from "./xml";

test("escapes RSS item descriptions once", () => {
  const out = rss(
    {
      title: "Feed",
      link: "https://example.com/feed",
      description: "Feed",
      items: [
        {
          id: "1",
          title: "R&B <live>",
          link: "https://example.com/1",
          description: "R&B <live> & more",
        },
      ],
    },
    "https://example.com/feed.xml"
  );
  expect(out).toContain("<description>R&amp;B &lt;live&gt; &amp; more</description>");
  expect(out).not.toContain("&amp;amp;");
  expect(out).not.toContain("&amp;lt;");
});

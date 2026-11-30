import { expect, test } from "bun:test";
import { load } from "cheerio";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ApiError } from "../lib";
import { Art, Async, Avatar, dayStart, Empty, errorText, Logo, Pane, Pager, Section, Stat, Tabs } from "./base";

const router = (children: ReactNode, path = "/") => <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>;

test("art draws a fallback when there is no image", () => {
  const $ = load(renderToStaticMarkup(router(<Art />)));
  const frame = $(".image-frame");
  expect(frame.attr("class")).toBe("image-frame art art-album art-none");
  expect(frame.attr("data-state")).toBe("error");
  expect(frame.find("img").length).toBe(0);
  expect(frame.find("svg path").attr("fill-rule")).toBe("evenodd");
});

test("art uses the small image endpoint and kind class when a picture exists", () => {
  const $ = load(renderToStaticMarkup(router(<Art image="0123456789abcdef0123456789abcdef" kind="user" />)));
  expect($(".image-frame").attr("class")).toBe("image-frame art art-user art-none");
  const img = $("img");
  expect(img.attr("src")).toBe("/api/image/0123456789abcdef0123456789abcdef?s=small");
  expect(img.attr("alt")).toBe("");
});

test("empty is a labelled state block", () => {
  const $ = load(renderToStaticMarkup(<Empty>Nothing yet</Empty>));
  expect($(".state.empty").text()).toBe("Nothing yet");
});

test("async renders data, hides a null reply and maps errors", () => {
  const data = load(
    renderToStaticMarkup(
      <Async q={{ data: { name: "ok" }, error: null, loading: false }}>{(d) => <b>{d.name}</b>}</Async>
    )
  );
  expect(data("b").text()).toBe("ok");

  const empty = load(
    renderToStaticMarkup(<Async q={{ data: null, error: null, loading: true }}>{() => <b>never</b>}</Async>)
  );
  expect(empty.root().text()).toBe("");

  const missing = load(
    renderToStaticMarkup(
      <Async q={{ data: null, error: Object.assign(new Error("gone"), { status: 404 }) as ApiError, loading: false }}>
        {() => <b>never</b>}
      </Async>
    )
  );
  expect(missing(".state.error").text()).toBe("Nothing here. gone");

  const broken = load(
    renderToStaticMarkup(
      <Async q={{ data: null, error: Object.assign(new Error("boom"), { status: 500 }) as ApiError, loading: false }}>
        {() => <b>never</b>}
      </Async>
    )
  );
  expect(broken(".state.error").text()).toBe("Something went wrong. boom");
});

test("section renders a linked title and a header more link", () => {
  const $ = load(
    renderToStaticMarkup(
      router(
        <Section title="Recent" more="/music" aside={<i>aside</i>}>
          body
        </Section>
      )
    )
  );
  expect($("section > header h2 a").attr("href")).toBe("/music");
  expect($("section > header h2 a").text()).toBe("Recent");
  expect($("section > header i").text()).toBe("aside");
  expect($("section > header a.more").attr("href")).toBe("/music");
  expect($("section > header a.more").text()).toContain("View all");
  expect($("section p.more-link").length).toBe(0);
  expect($("section").text()).toContain("body");
});

test("section supports a sub heading and a footer more link", () => {
  const $ = load(
    renderToStaticMarkup(
      router(
        <Section title="Tracks" sub more="/tracks" moreLabel="All tracks" foot>
          body
        </Section>
      )
    )
  );
  expect($("section.sub > header h3").text()).toBe("Tracks");
  expect($("section > header a.more").length).toBe(0);
  expect($("section p.more-link a.more").attr("href")).toBe("/tracks");
  expect($("section p.more-link a.more").text()).toContain("All tracks");
});

test("section keeps server links as plain anchors", () => {
  const $ = load(
    renderToStaticMarkup(
      router(
        <Section title="Docs" more="/api/docs">
          body
        </Section>
      )
    )
  );
  expect($("header h2 a").attr("href")).toBe("/api/docs");
  expect($("header a.more").attr("href")).toBe("/api/docs");
});

test("stat renders its label, value and optional hint", () => {
  const $ = load(renderToStaticMarkup(<Stat label="Plays" value={123} hint="this year" />));
  expect($(".stat-label").text()).toBe("Plays");
  expect($(".stat-value").text()).toBe("123");
  expect($(".stat-hint").text()).toBe("this year");
  expect(load(renderToStaticMarkup(<Stat label="Plays" value={0} />))(".stat-hint").length).toBe(0);
});

test("tabs marks the active route", () => {
  const $ = load(
    renderToStaticMarkup(
      router(
        <Tabs
          items={[
            ["/one", "One"],
            ["/two", "Two"],
          ]}
        />,
        "/two"
      )
    )
  );
  const links = $("nav.tabs a");
  expect(links.length).toBe(2);
  expect(links.eq(0).attr("href")).toBe("/one");
  expect(links.eq(0).attr("aria-current")).toBeUndefined();
  expect(links.eq(1).attr("aria-current")).toBe("page");
  expect(links.eq(1).attr("class")).toContain("active");
});

test("dayStart converts the picked days to Unix seconds and can include the end day", () => {
  expect(dayStart(null)).toBeUndefined();
  const from = dayStart("2026-01-15")!;
  const to = dayStart("2026-01-15", true)!;
  expect(to - from).toBe(86400);
  expect(dayStart("2026-01-15", true)).toBe(to);
});

test("pager stays out of the way for a single page", () => {
  const $ = load(renderToStaticMarkup(router(<Pager total={10} limit={20} />)));
  expect($(".pager").length).toBe(0);
});

test("pager renders page controls for multiple pages", () => {
  const $ = load(renderToStaticMarkup(router(<Pager total={60} limit={20} />)));
  expect($(".pager").length).toBe(1);
  expect($(".pager").text()).toContain("3");
});

test("errorText keeps Error messages and stringifies other values", () => {
  expect(errorText(new Error("bad"))).toBe("bad");
  expect(errorText("bad")).toBe("bad");
  expect(errorText(404)).toBe("404");
});

test("avatars link to profiles unless they are plain", () => {
  const user = { username: "alice", image: null, cosmetics: [], showCosmetics: true };
  const linked = load(renderToStaticMarkup(router(<Avatar user={user} size={48} />)));
  expect(linked("a.avatar").attr("href")).toBe("/user/alice");
  expect(linked("a.avatar").attr("aria-label")).toBe("alice");
  expect(linked("a.avatar").attr("style")).toContain("width:48px");

  const plain = load(renderToStaticMarkup(router(<Avatar user={user} size={32} plain />)));
  expect(plain("a.avatar").length).toBe(0);
  expect(plain("span.avatar").attr("aria-hidden")).toBe("true");
  expect(plain("span.avatar").attr("style")).toContain("width:32px");
});

test("logo exposes the wordmark name to assistive technology", () => {
  const $ = load(renderToStaticMarkup(<Logo />));
  expect($(".wordmark").attr("role")).toBe("img");
  expect($(".wordmark").attr("aria-label")).toBe("sonosphere");
  expect($("svg").length).toBe(2);
});

test("pane renders its content", () => {
  const $ = load(renderToStaticMarkup(<Pane>content</Pane>));
  expect($.root().text()).toBe("content");
});

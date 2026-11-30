import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ContentList } from "../../shared/admin-content";
import * as real from "../lib";

type Reply = { data?: unknown; error?: Error };
const replies = new Map<string, Reply>();
const paths: string[] = [];
const titles: (string | null | undefined)[] = [];

mock.module("../lib", () => ({
  ...real,
  useApi: (path: string) => {
    paths.push(path);
    const reply = replies.get(path);
    return {
      data: reply?.data ?? null,
      error: reply?.error ?? null,
      loading: false,
      reload: () => {},
    };
  },
  useTitle: (title: string | null | undefined) => {
    titles.push(title);
  },
  invalidateAll: () => {},
}));

const { Content } = await import("./content");

function render(path = "/admin/content") {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[path]}>
        <Content />
      </MemoryRouter>
    )
  );
}

test("lists shouts with author, page and report details", () => {
  paths.length = 0;
  titles.length = 0;
  const list: ContentList = {
    total: 1,
    items: [
      {
        id: 11,
        body: "A loud shout",
        author: "listener",
        createdAt: 1_700_000_000,
        page: { link: "/music/Artist", label: "Artist page" },
        targetType: "artist",
        reports: 2,
      },
    ],
    limit: 20,
    page: 1,
    offset: 0,
  };
  replies.set("/admin/content?kind=shouts", { data: list });
  const $ = render();
  expect(paths.filter((path) => path.startsWith("/admin/"))).toEqual(["/admin/content?kind=shouts"]);
  expect(titles).toEqual(["Content"]);
  expect($("h2").length).toBe(0);
  expect($("body").text()).toContain("1 found");
  expect($("li").text()).toContain("A loud shout");
  expect($('a[href="/admin/users/listener"]').text()).toBe("listener");
  expect($('a[href="/music/Artist"]').text()).toBe("Artist page");
  expect($("li").text()).toContain("2 open reports");
  expect($("button").filter((_, b) => $(b).text() === "Delete").length).toBe(1);
  expect($("button").filter((_, b) => $(b).text() === "Clear").length).toBe(0);
});

test("journal rows show the post link, excerpt and comment count", () => {
  paths.length = 0;
  const list: ContentList = {
    total: 1,
    items: [
      {
        id: 12,
        title: "A journal",
        excerpt: "An excerpt",
        author: "writer",
        createdAt: 1_700_000_000,
        updatedAt: 1_700_000_000,
        link: "/journal/12",
        comments: 4,
        reports: 0,
      },
    ],
    limit: 20,
    page: 1,
    offset: 0,
  };
  replies.set("/admin/content?kind=journals", { data: list });
  const $ = render("/admin/content?kind=journals");
  expect($('a[href="/journal/12"]').text()).toBe("A journal");
  expect($("li").text()).toContain("An excerpt");
  expect($("li").text()).toContain("4 comments");
  expect($("li").text()).not.toContain("open report");
});

test("wiki rows show the version, lock badge and locked-pages controls", () => {
  paths.length = 0;
  const list: ContentList = {
    total: 1,
    items: [
      {
        id: 13,
        itemType: "artist",
        itemId: 5,
        version: 3,
        latest: true,
        excerpt: "Wiki excerpt",
        author: null,
        createdAt: 1_700_000_000,
        page: { link: "/music/Artist/wiki", label: "Artist wiki" },
        locked: true,
        reports: 0,
      },
    ],
    limit: 20,
    page: 1,
    offset: 0,
  };
  replies.set("/admin/content?kind=wikis&locked=1", { data: list });
  replies.set("/admin/wiki/locks", {
    data: {
      items: [
        {
          type: "artist",
          id: 5,
          page: { link: "/music/Artist/wiki", label: "Artist wiki" },
          by: "Ada",
          reason: "Edit war",
          at: 1_700_000_000,
        },
      ],
    },
  });
  const $ = render("/admin/content?kind=wikis&locked=1");
  expect(paths.filter((path) => path.startsWith("/admin/"))).toEqual([
    "/admin/content?kind=wikis&locked=1",
    "/admin/wiki/locks",
  ]);
  expect($('a[href="/music/Artist/wiki"]').first().text()).toBe("Artist wiki");
  expect($("li").first().text()).toContain("Artist");
  expect($("li").first().text()).toContain("version 3 (current)");
  expect($("li").first().text()).toContain("Locked");
  expect($("li").first().text()).toContain("deleted user");
  expect($("button").filter((_, b) => $(b).text() === "History and lock").length).toBe(1);
  expect($("button").filter((_, b) => $(b).text() === "Delete revision").length).toBe(1);
  expect($("body").text()).toContain("Locked wikis");
  expect($("body").text()).toContain("Ada");
  expect($("body").text()).toContain("Edit war");
});

test("no locked wikis leaves a short empty notice", () => {
  replies.set("/admin/content?kind=wikis", { data: { total: 0, items: [], limit: 20, page: 1, offset: 0 } });
  replies.set("/admin/wiki/locks", { data: { items: [] } });
  const $ = render("/admin/content?kind=wikis");
  expect($(".state.empty").text()).toBe("Nothing matches.");
  expect($("body").text()).toContain("No wiki is locked.");
  expect($("tbody tr").length).toBe(0);
});

test("a failed content request shows the shared error state", () => {
  replies.set("/admin/content?kind=shouts", { error: Object.assign(new Error("Content down"), { status: 500 }) });
  const $ = render();
  expect($(".state.error").text()).toContain("Content down");
  expect($("li").length).toBe(0);
});

import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Changelog, ChangelogCommits, ChangelogPost } from "../../shared/changelog";
import * as real from "../lib";

type Reply = { data?: unknown; error?: Error };
const replies = new Map<string | null, Reply>();
const paths: (string | null)[] = [];
const titles: (string | null | undefined)[] = [];

mock.module("../lib", () => ({
  ...real,
  useApi: (path: string | null) => {
    paths.push(path);
    const reply = replies.get(path);
    return {
      data: reply?.data ?? null,
      error: reply?.error ?? null,
      loading: false,
      reload: () => {},
    };
  },
  useAuth: () => ({
    me: { username: "admin" },
    setMe: () => {},
    refresh: () => {},
  }),
  useTitle: (title: string | null | undefined) => {
    titles.push(title);
  },
  invalidateAll: () => {},
}));

const { ChangelogEditor, ChangelogPosts } = await import("./changelog");

const post = (id: number, title: string, overrides: Partial<ChangelogPost> = {}): ChangelogPost => ({
  id,
  title,
  body: `Body of ${title}`,
  author: "Ada",
  editor: "Ada",
  createdAt: 1_700_000_000,
  updatedAt: 1_700_000_000,
  ...overrides,
});

function renderPosts(path = "/admin/changelog") {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[path]}>
        <ChangelogPosts />
      </MemoryRouter>
    )
  );
}

function renderEditor(path = "/admin/changelog/new") {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/admin/changelog/new" element={<ChangelogEditor />} />
          <Route path="/admin/changelog/:id/edit" element={<ChangelogEditor />} />
        </Routes>
      </MemoryRouter>
    )
  );
}

test("lists posts, marking edited entries and linking to their changelog anchors", () => {
  paths.length = 0;
  replies.set("/changelog?page=1", {
    data: {
      items: [post(1, "First"), post(2, "Second", { updatedAt: 1_700_001_000, editor: "Grace" })],
      total: 2,
      limit: 20,
    } satisfies Changelog,
  });
  const $ = renderPosts();
  expect(paths).toEqual(["/changelog?page=1"]);
  expect($("h2").text()).toBe("Changelog posts");
  expect($('a[href="/admin/changelog/new"]').text()).toBe("New post");
  expect($('a[href="/changelog#post-1"]').text()).toBe("First");
  expect($('a[href="/admin/changelog/1/edit"]').length).toBe(1);
  expect($("li").first().text()).toContain("Ada");
  expect($("li").first().text()).not.toContain("edited by");
  expect($("li").last().text()).toContain("Ada, edited by Grace");
  expect($("button").filter((_, b) => $(b).text() === "Delete").length).toBe(2);
});

test("an empty changelog shows the empty state", () => {
  replies.set("/changelog?page=1", { data: { items: [], total: 0, limit: 20 } satisfies Changelog });
  const $ = renderPosts();
  expect($(".state.empty").text()).toBe("No changelog posts yet.");
  expect($("li").length).toBe(0);
});

test("a failed post list shows the shared error state", () => {
  replies.set("/changelog?page=1", { error: Object.assign(new Error("Changelog down"), { status: 500 }) });
  const $ = renderPosts();
  expect($(".state.error").text()).toContain("Changelog down");
});

test("a new post editor shows the form and recent commits", () => {
  paths.length = 0;
  titles.length = 0;
  replies.set(null, {});
  replies.set("/admin/changelog/commits", {
    data: {
      items: [
        {
          hash: "abcdef1234567890",
          subject: "Tidy the changelog",
          committedAt: "2026-11-29T12:00:00Z",
          author: "Ada",
          additions: 12,
          deletions: 3,
        },
      ],
    } satisfies ChangelogCommits,
  });
  const $ = renderEditor();
  expect(titles).toEqual(["New changelog post"]);
  expect($("h2").text()).toBe("New changelog post");
  expect($("input").val()).toBe("");
  expect($("button").filter((_, b) => $(b).text() === "Publish").length).toBe(1);
  expect($('[aria-labelledby="recent-commits-heading"]').text()).toContain("Tidy the changelog");
  expect($('[aria-labelledby="recent-commits-heading"]').text()).toContain("Ada");
  expect($("code").text()).toBe("abcdef1");
  expect($('span[aria-label="12 lines added"]').text()).toBe("+12");
  expect($('span[aria-label="3 lines removed"]').text()).toBe("−3");
});

test("an edit loads the existing post and offers save", () => {
  titles.length = 0;
  replies.set("/admin/changelog/7", { data: post(7, "Existing title", { body: "Hello" }) });
  replies.set("/admin/changelog/commits", { data: { items: [] } satisfies ChangelogCommits });
  const $ = renderEditor("/admin/changelog/7/edit");
  expect(titles).toEqual(["Edit changelog post"]);
  expect($("h2").text()).toBe("Edit changelog post");
  expect($("input").val()).toBe("Existing title");
  expect($("button").filter((_, b) => $(b).text() === "Save changes").length).toBe(1);
  expect($(".state.empty").text()).toBe("No commits available.");
});

test("a failed post load offers a retry instead of the editor", () => {
  replies.set("/admin/changelog/7", { error: Object.assign(new Error("Post missing"), { status: 404 }) });
  const $ = renderEditor("/admin/changelog/7/edit");
  expect($('[role="alert"]').text()).toContain("Post missing");
  expect($('[role="alert"]').text()).toContain("Try again");
  expect($("input").length).toBe(0);
});

test("a failed commit history does not block the editor", () => {
  replies.set("/admin/changelog/7", { data: post(7, "Still editable") });
  replies.set("/admin/changelog/commits", {
    error: Object.assign(new Error("Git log unavailable"), { status: 500 }),
  });
  const $ = renderEditor("/admin/changelog/7/edit");
  expect($('[role="alert"]').text()).toContain("Git log unavailable");
  expect($("input").val()).toBe("Still editable");
  expect($("button").filter((_, b) => $(b).text() === "Try again").length).toBe(1);
});

import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { AdminTagList } from "../../../shared/admin-content";
import type { ApiError } from "../../lib";

const state = {
  page: null as AdminTagList | null,
  error: null as ApiError | null,
  lastPath: "",
};

mock.module("../../lib", () => ({
  useAuth: () => ({ me: null, setMe: () => {}, refresh: () => {} }),
  useApi: (path: string | null) => {
    if (path?.startsWith("/admin/tags")) state.lastPath = path;
    return path?.startsWith("/admin/tags")
      ? { data: state.page, error: state.error, loading: false, reload: () => {}, setData: () => {} }
      : { data: null, error: null, loading: false, reload: () => {}, setData: () => {} };
  },
  useParam: () => ["", () => {}],
  api: async () => ({}),
  useTitle: () => {},
  ago: () => "",
  date: () => "",
  dateTime: () => "",
  num: (n: number) => n.toLocaleString("en"),
  qs: (o: Record<string, string | number | boolean | null | undefined>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
    const s = p.toString();
    return s ? `?${s}` : "";
  },
  imageUrl: () => "",
  periods: () => [],
  userUrl: (name: string) => `/user/${encodeURIComponent(name)}`,
  artistUrl: () => "",
  albumUrl: () => "",
  trackUrl: () => "",
  tagUrl: (name: string) => `/tag/${encodeURIComponent(name)}`,
  invalidateAll: () => {},
}));

const { Tags } = await import("./tags");

const page: AdminTagList = {
  items: [
    { id: 1, name: "shoegaze", uses: 1200, users: 40, imported: 5 },
    { id: 2, name: "dream pop", uses: 0, users: 0, imported: null },
  ],
  total: 2,
  limit: 50,
  page: 1,
  offset: 0,
};

function render(path = "/admin/tags") {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[path]}>
        <Tags />
      </MemoryRouter>
    )
  );
}

test("lists tags with usage counts and links to the public tag page", () => {
  state.page = page;
  state.error = null;
  const $ = render();
  expect($("tbody tr").length).toBe(2);
  expect($("a[href='/tag/shoegaze']").text()).toBe("shoegaze");
  expect($("a[href='/tag/dream%20pop']").text()).toBe("dream pop");
  expect($.text()).toContain("1,200");
  expect($.text()).toContain("40");
  expect($.text()).toContain("5");
  expect($.text()).toContain("0");
  expect($("button").filter((_, b) => $(b).text() === "Delete").length).toBe(2);
  expect($("input[aria-label='Search']").attr("placeholder")).toBe("Search tags");
});

test("search and sort query state reach the request", () => {
  state.page = { ...page, total: 1 };
  const $ = render("/admin/tags?q=rock&sort=name&page=2");
  expect(state.lastPath).toBe("/admin/tags?q=rock&sort=name&page=2");
  expect($("input[aria-label='Search']").val()).toBe("rock");
  expect($.text()).toContain("A to Z");
});

test("an empty result shows the empty state", () => {
  state.page = { ...page, items: [], total: 0 };
  state.error = null;
  const $ = render("/admin/tags?q=nothing");
  expect($(".state.empty").text()).toBe("No tags match.");
});

test("tag list errors render the shared error state", () => {
  state.page = null;
  state.error = Object.assign(new Error("Tags unavailable"), { status: 500 });
  const $ = render();
  expect($(".state.error").text()).toContain("Tags unavailable");
});

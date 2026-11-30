import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { CatalogueSearch } from "../../../shared/admin-content";
import type { ApiError } from "../../lib";

const state = {
  page: null as CatalogueSearch | null,
  error: null as ApiError | null,
  lastPath: "",
};

mock.module("../../lib", () => ({
  useAuth: () => ({ me: null, setMe: () => {}, refresh: () => {} }),
  useApi: (path: string | null) => {
    if (path?.startsWith("/admin/catalogue/search")) state.lastPath = path;
    return path?.startsWith("/admin/catalogue/search")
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
  userUrl: () => "",
  artistUrl: (name: string) => `/music/${encodeURIComponent(name)}`,
  albumUrl: (artist: string, album: string) => `/music/${encodeURIComponent(artist)}/${encodeURIComponent(album)}`,
  trackUrl: (artist: string, track: string) => `/music/${encodeURIComponent(artist)}/_/${encodeURIComponent(track)}`,
  tagUrl: () => "",
  invalidateAll: () => {},
}));

const { Browse } = await import("./browse");

const page: CatalogueSearch = {
  items: [
    {
      id: 10,
      name: "Slowdive",
      artist: null,
      createdAt: 1,
      tracks: 120,
      albums: 8,
      scrobbles: 45600,
    },
  ],
  total: 1,
  limit: 50,
  page: 1,
  offset: 0,
};

function render(path = "/admin/catalogue") {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[path]}>
        <Browse />
      </MemoryRouter>
    )
  );
}

test("artist search lists artist totals and links", () => {
  state.page = page;
  state.error = null;
  const $ = render();
  expect(state.lastPath).toBe("/admin/catalogue/search?kind=artist");
  expect($.text()).toContain("1 artist");
  expect($("a[href='/music/Slowdive']").text()).toBe("Slowdive");
  expect($.text()).toContain("45,600");
  expect($.text()).toContain("8");
  expect($.text()).toContain("Artists");
  expect($("th").filter((_, th) => $(th).text() === "Artist").length).toBe(0);
  expect($("button").filter((_, b) => $(b).text() === "Track list").length).toBe(0);
  expect($("button").filter((_, b) => $(b).text() === "Rename").length).toBe(1);
  expect($("button").filter((_, b) => $(b).text() === "Details").length).toBe(1);
  expect($("button").filter((_, b) => $(b).text() === "Merge into…").length).toBe(1);
});

test("album and track searches change columns and actions", () => {
  state.page = {
    ...page,
    items: [
      {
        id: 11,
        name: "Souvlaki",
        artist: "Slowdive",
        createdAt: 1,
        tracks: 10,
        albums: null,
        scrobbles: 900,
      },
    ],
  };
  const album = render("/admin/catalogue?kind=album&q=souv");
  expect(state.lastPath).toBe("/admin/catalogue/search?kind=album&q=souv");
  expect(album("a[href='/music/Slowdive/Souvlaki']").text()).toBe("Souvlaki");
  expect(album("th").filter((_, th) => album(th).text() === "Artist").length).toBe(1);
  expect(album("button").filter((_, b) => album(b).text() === "Track list").length).toBe(1);
  expect(album("input[aria-label='Search']").attr("placeholder")).toBe("Search albums");

  const track = render("/admin/catalogue?kind=track&q=souv");
  expect(state.lastPath).toBe("/admin/catalogue/search?kind=track&q=souv");
  expect(track("a[href='/music/Slowdive/_/Souvlaki']").text()).toBe("Souvlaki");
  expect(track("th").filter((_, th) => track(th).text() === "Tracks").length).toBe(0);
  expect(track("input[aria-label='Search']").attr("placeholder")).toBe("Search tracks");
});

test("an empty catalogue search shows the empty state", () => {
  state.page = { ...page, items: [], total: 0 };
  state.error = null;
  const $ = render();
  expect($(".state.empty").text()).toBe("Nothing matches.");
});

test("catalogue search errors render the shared error state", () => {
  state.page = null;
  state.error = Object.assign(new Error("Catalogue unavailable"), { status: 503 });
  const $ = render();
  expect($(".state.error").text()).toContain("Catalogue unavailable");
});

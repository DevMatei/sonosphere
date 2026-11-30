import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import type { CatalogueDetails, CatalogueSearch, Tracklist } from "../../../shared/admin-content";
import type { ApiError } from "../../lib";

const state = {
  details: null as CatalogueDetails | null,
  tracks: [] as Tracklist["tracks"],
  search: { items: [], total: 0, limit: 50, page: 1, offset: 0 } as CatalogueSearch,
  error: null as ApiError | null,
  paths: [] as string[],
};

mock.module("../../lib", () => ({
  useAuth: () => ({ me: null, setMe: () => {}, refresh: () => {} }),
  useApi: (path: string | null) => {
    if (path) state.paths.push(path);
    if (path?.startsWith("/admin/catalogue/details"))
      return { data: state.details, error: state.error, loading: false, reload: () => {}, setData: () => {} };
    if (path?.startsWith("/admin/catalogue/tracklist"))
      return {
        data: { tracks: state.tracks },
        error: state.error,
        loading: false,
        reload: () => {},
        setData: () => {},
      };
    if (path?.startsWith("/admin/catalogue/search"))
      return { data: state.search, error: state.error, loading: false, reload: () => {}, setData: () => {} };
    return { data: null, error: null, loading: false, reload: () => {}, setData: () => {} };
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
  artistUrl: () => "",
  albumUrl: () => "",
  trackUrl: () => "",
  tagUrl: () => "",
  invalidateAll: () => {},
}));

const { DetailsDialog, MergeDialog, RenameDialog, TracklistDialog } = await import("./dialogs");

const item = { id: 10, name: "Souvlaki", artist: "Slowdive" };

function render(node: ReactNode) {
  return load(renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>));
}

test("rename dialog starts from the current name and blocks an unchanged save", () => {
  const $ = render(<RenameDialog kind="album" item={item} close={() => {}} done={() => {}} />);
  expect($.text()).toContain("Rename album");
  expect($.text()).toContain("Souvlaki by Slowdive");
  expect($("input").val()).toBe("Souvlaki");
  expect(
    $("button")
      .filter((_, b) => $(b).text() === "Rename")
      .attr("aria-disabled")
  ).toBe("true");
  expect($("button").filter((_, b) => $(b).text() === "Cancel").length).toBe(1);
});

test("details dialog edits album metadata", () => {
  state.paths = [];
  state.error = null;
  state.details = { mbid: "abc", releaseDate: "1993-05-01", releaseType: "album" };
  const $ = render(<DetailsDialog kind="album" item={item} close={() => {}} done={() => {}} />);
  expect(state.paths[0]).toBe("/admin/catalogue/details?kind=album&id=10");
  expect($.text()).toContain("Edit album details");
  expect($("input").first().val()).toBe("1993-05-01");
  expect($.text()).toContain("Album");
  expect($("button").filter((_, b) => $(b).text() === "Save").length).toBe(1);
});

test("details dialog errors stay inside the modal", () => {
  state.paths = [];
  state.details = null;
  state.error = Object.assign(new Error("Details unavailable"), { status: 500 });
  const $ = render(<DetailsDialog kind="track" item={item} close={() => {}} done={() => {}} />);
  expect($(".state.error").text()).toContain("Details unavailable");
  expect($.text()).toContain("Edit track details");
});

test("merge dialog lists candidates and skips the source item", () => {
  state.paths = [];
  state.error = null;
  state.search = {
    items: [
      { id: 10, name: "Souvlaki", artist: "Slowdive", createdAt: 1, tracks: 1, albums: 1, scrobbles: 1 },
      { id: 11, name: "Just for a Day", artist: "Slowdive", createdAt: 1, tracks: 1, albums: 1, scrobbles: 2 },
    ],
    total: 2,
    limit: 50,
    page: 1,
    offset: 0,
  };
  const $ = render(
    <MergeDialog
      kind="album"
      item={{ ...item, createdAt: 1, tracks: 1, albums: 1, scrobbles: 5 }}
      close={() => {}}
      done={() => {}}
    />
  );
  expect($.text()).toContain("Merge album");
  expect($.text()).toContain("#10");
  expect($.text()).toContain("Just for a Day");
  expect($.text()).not.toContain("Souvlaki · #10");
  expect($("button").filter((_, b) => $(b).text() === "Keep this").length).toBe(1);
  expect(state.paths.at(-1)).toBe("/admin/catalogue/search?kind=album&q=Souvlaki&limit=8");
});

test("tracklist dialog shows tracks, new markers and a disabled save", () => {
  state.error = null;
  state.tracks = [
    { id: 1, name: "Alison", artist: "Slowdive" },
    { id: -5, name: "Untitled", artist: "Slowdive" },
  ];
  const $ = render(
    <TracklistDialog item={{ id: 10, name: "Souvlaki", artist: "Slowdive" }} close={() => {}} done={() => {}} />
  );
  expect($.text()).toContain("Edit track list");
  expect($("ol > li").length).toBe(2);
  expect($("ol > li").first().text()).toContain("Alison");
  expect($("ol > li").last().text()).toContain("new");
  expect($("button[aria-label='Remove Alison']").length).toBe(1);
  expect(
    $("button")
      .filter((_, b) => $(b).text() === "Save")
      .attr("aria-disabled")
  ).toBe("true");
});

test("empty tracklists say so", () => {
  state.error = null;
  state.tracks = [];
  state.search = { items: [], total: 0, limit: 50, page: 1, offset: 0 };
  const $ = render(
    <TracklistDialog item={{ id: 10, name: "Souvlaki", artist: null }} close={() => {}} done={() => {}} />
  );
  expect($.text()).toContain("No tracks.");
});

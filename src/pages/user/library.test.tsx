import { expect, test } from "bun:test";
import type { RecentTrack, TopArtist } from "../../../shared/listening";
import type { UserRecent, UserTop } from "../../../shared/users";
import { installBrowserStubs, renderPage, setApi } from "../test-utils";

installBrowserStubs();
const { Library, rangeIds } = await import("./library");

const recent: RecentTrack = {
  id: 7,
  playedAt: 1_700_000_000,
  trackId: 3,
  title: "Lorelei",
  duration: 220,
  artist: "Cocteau Twins",
  album: "Treasure",
  image: null,
  user: "alice",
  userImage: null,
  loved: 0,
};
const artist: TopArtist = { id: 1, name: "Cocteau Twins", image: null, playcount: 12, listeners: 9 };

const recentPage = (items: RecentTrack[] = [recent]): UserRecent => ({
  items,
  total: items.length,
  limit: 50,
  page: 1,
  offset: 0,
  nowPlaying: null,
});
const topPage = (items: unknown[]): UserTop => ({
  items: items as TopArtist[],
  total: items.length,
  limit: 50,
  page: 1,
  offset: 0,
  counts: { playcount: 12, listeners: 4, artists: 1, albums: 1, tracks: 1 },
});

function useLibraryData(recentData: UserRecent = recentPage(), topData: UserTop = topPage([artist])) {
  setApi((path) => {
    if (path.startsWith("/user/recent")) return recentData;
    if (path.startsWith("/user/top")) return topData;
    return null;
  });
}

test("selects click and shift ranges in either direction", () => {
  expect(rangeIds([1, 2, 3, 4], null, 3)).toEqual([]);
  expect(rangeIds([1, 2, 3, 4], 2, 4)).toEqual([2, 3, 4]);
  expect(rangeIds([1, 2, 3, 4], 4, 2)).toEqual([2, 3, 4]);
  expect(rangeIds([1, 2, 3, 4], 9, 2)).toEqual([]);
  expect(rangeIds([], 1, 1)).toEqual([]);
});

test("renders scrobbles with the library tabs and bulk controls for the owner", () => {
  useLibraryData();
  const $ = renderPage(<Library name="alice" mine />, { route: "/user/alice/library" });
  expect(
    $("nav.tabs.sub a")
      .map((_, a) => $(a).text())
      .get()
  ).toEqual(["user.statScrobbles", "user.statArtists", "user.statAlbums", "user.statTracks"]);
  expect($("nav.tabs.sub a.active").text()).toBe("user.statScrobbles");
  expect($("p.muted").first().text()).toBe("user.scrobbleCount");
  expect($(".bulk-bar").length).toBe(1);
  expect($(".bulk-bar button").first().text()).toBe("user.selectScrobbles");
  expect($("tr#scrobble-7").length).toBe(1);
  expect($("a[href='/music/Cocteau+Twins/_/Lorelei']").text()).toBe("Lorelei");
});

test("hides scrobble selection controls from other viewers", () => {
  useLibraryData({ ...recentPage(), nowPlaying: null, shareable: true });
  const $ = renderPage(<Library name="alice" mine={false} />, { route: "/user/alice/library" });
  expect($(".bulk-bar").length).toBe(0);
  expect($("tr#scrobble-7").length).toBe(1);
  expect($("tr#scrobble-7 .scrobble-menu-trigger").length).toBe(1);
});

test("restores library filters from a link and carries them across tabs without the cursor", () => {
  const requests: string[] = [];
  setApi((path) => {
    requests.push(path);
    return recentPage();
  });
  const query = "artist=Cocteau+Twins&album=Treasure&albumArtist=Cocteau+Twins&source=import&to=2026-12-01";
  const $ = renderPage(<Library name="alice" mine />, { route: `/user/alice/library?${query}&before=10,7` });
  expect($("input[name=artist]").val()).toBe("Cocteau Twins");
  expect($("input[name=album]").val()).toBe("Treasure");
  expect($("input[name=source]").val()).toBe("import");
  expect($("nav.tabs.sub a").last().attr("href")).toBe(`/user/alice/library/tracks?${query}`);
  const recent = requests.find((path) => path.startsWith("/user/recent"));
  const params = new URL(recent!, "https://sonosphere.test").searchParams;
  expect(Object.fromEntries(params)).toMatchObject({
    artist: "Cocteau Twins",
    album: "Treasure",
    albumArtist: "Cocteau Twins",
    source: "import",
    before: "10,7",
    to: String(new Date(2026, 11, 2).getTime() / 1000),
  });
});

test("filters rows for the artist tab and links into the artist library", () => {
  useLibraryData(recentPage(), topPage([artist, { id: 9, title: "Not an artist" }]));
  const $ = renderPage(<Library name="alice" mine={false} />, {
    route: "/user/alice/library/artists",
    path: "/user/:name/library/:kind",
  });
  expect($("nav.tabs.sub a.active").text()).toBe("user.statArtists");
  expect($("table.chartlist tbody tr").length).toBe(1);
  expect($("table.chartlist .c-rank").text()).toBe("1");
  expect($("table.chartlist a[href='/music/Cocteau+Twins']").text()).toBe("Cocteau Twins");
  expect($("table.chartlist a[href='/user/alice/library/music/Cocteau+Twins']").length).toBe(1);
});

test("shows the private-history message when the API hides the library", () => {
  useLibraryData({ ...recentPage([]), hidden: true });
  const $ = renderPage(<Library name="alice" mine={false} />, { route: "/user/alice/library" });
  expect($(".state.empty").text()).toContain("user.historyPrivate");
  expect($(".bulk-bar").length).toBe(0);
  expect($(".scrobble-menu-trigger").length).toBe(0);
});

test("shows an empty artist library for a period with no plays", () => {
  useLibraryData(recentPage(), { ...topPage([]), counts: undefined });
  const $ = renderPage(<Library name="alice" mine={false} />, {
    route: "/user/alice/library/artists",
    path: "/user/:name/library/:kind",
  });
  expect($(".state.empty").text()).toBe("user.nothingForPeriod");
});

import { expect, test } from "bun:test";
import type { Obsessions as ObsessionList } from "../../../shared/obsessions";
import type { UserPlaylists } from "../../../shared/playlists";
import type { Neighbours as NeighbourList, People as PeopleList, UserTags as UserTagList } from "../../../shared/users";
import { installBrowserStubs, renderPage, setApi, setAuth } from "../test-utils";

installBrowserStubs();
const { Neighbours, Obsessions, People, Playlists, UserTags } = await import("./social");

const person = {
  id: 2,
  username: "bob",
  realname: "Bob",
  country: "GB",
  image: null,
  isFollowing: true,
  lastTrack: { title: "Lorelei", artist: "Cocteau Twins", playedAt: 1_700_000_000 },
};
const people = (items: (typeof person)[]): PeopleList => ({
  items,
  total: items.length,
  limit: 50,
  page: 1,
  offset: 0,
});

test("lists people with their last played track and an empty state", () => {
  setApi(() => people([person]));
  const $ = renderPage(<People list="following" name="alice" empty="nothing here" />);
  expect($("ul.userlist > li").length).toBe(1);
  expect($("ul.userlist a[href='/user/bob']").text()).toBe("bob");
  expect($("ul.userlist a[href='/music/Cocteau+Twins/_/Lorelei']").text()).toBe("Lorelei");
  expect($("ul.userlist").text()).toContain("Cocteau Twins");

  setApi(() => people([]));
  const empty = renderPage(<People list="followers" name="alice" empty="nothing here" />);
  expect(empty(".state.empty").text()).toBe("nothing here");
});

test("marks the newest obsession as current and gives the owner remove controls", () => {
  setAuth({ username: "alice" });
  const obsessions: ObsessionList = {
    items: [
      {
        id: 1,
        comment: "on repeat",
        createdAt: 1_700_000_000,
        trackId: 4,
        title: "Lorelei",
        duration: 220,
        artist: "Cocteau Twins",
        album: "Treasure",
        image: null,
        loved: 0,
      },
      {
        id: 2,
        comment: "",
        createdAt: 1_600_000_000,
        trackId: 5,
        title: "Cherry-Coloured Funk",
        duration: 200,
        artist: "Cocteau Twins",
        album: "Heaven or Las Vegas",
        image: null,
        loved: 0,
      },
    ],
    total: 2,
    limit: 50,
    page: 1,
    offset: 0,
  };
  setApi(() => obsessions);
  const $ = renderPage(<Obsessions name="alice" mine />);
  expect($("li.obsession").length).toBe(2);
  expect($("li.obsession").first().hasClass("current")).toBe(true);
  expect($("li.obsession").first().find(".badge").text()).toBe("user.current");
  expect($("li.obsession").first().text()).toContain("on repeat");
  expect(
    $("li.obsession")
      .first()
      .find("button")
      .filter((_, b) => $(b).text() === "user.remove").length
  ).toBe(1);

  setAuth({ username: "visitor" });
  const visitor = renderPage(<Obsessions name="alice" mine={false} />);
  expect(visitor("li.obsession").first().find("button").text()).toBe("messages.report");
});

test("shows the owner playlist form and the playlist cards", () => {
  setAuth({ username: "alice" });
  const playlists: UserPlaylists = {
    items: [{ id: 3, title: "Dream pop", description: "", createdAt: 1_700_000_000, trackCount: 8, image: null }],
    total: 1,
    limit: 50,
  };
  setApi(() => playlists);
  const $ = renderPage(<Playlists name="alice" mine />);
  expect($("form.inline-form input[aria-label='user.newPlaylistTitle']").length).toBe(1);
  expect($("form.inline-form button").text()).toBe("user.createPlaylist");
  expect($(".templates button").length).toBe(7);
  expect($("a.mcard[href='/playlist/3'] strong").text()).toBe("Dream pop");
  expect($("a.mcard[href='/playlist/3'] span").text()).toBe("user.trackCount");

  const visitor = renderPage(<Playlists name="alice" mine={false} />);
  expect(visitor("form.inline-form").length).toBe(0);
  expect(visitor(".templates").length).toBe(0);
  expect(visitor("a.mcard[href='/playlist/3']").length).toBe(1);
});

test("switches between tag chips and the tagged items view", () => {
  setApi(() => ({ items: [{ name: "shoegaze", count: 4 }], total: 1, limit: 50 }) as UserTagList);
  const chips = renderPage(<UserTags name="alice" />);
  expect(chips(".chips button").text()).toContain("shoegaze");
  expect(chips(".chips button b").text()).toBe("4");

  setApi(
    () =>
      ({
        items: [{ type: "artist", id: 7, name: "Cocteau Twins", artist: null }],
        total: 1,
        page: 1,
        offset: 0,
        limit: 50,
        tagged: true,
      }) as UserTagList
  );
  const tagged = renderPage(<UserTags name="alice" />, { route: "/user/alice/tags?tag=shoegaze" });
  expect(tagged("h2").text()).toContain("user.taggedBy");
  expect(tagged("h2 a[href='/tag/shoegaze']").text()).toBe("shoegaze");
  expect(tagged("ul.plain li .badge").text()).toBe("user.badgeArtist");
  expect(tagged("ul.plain a[href='/music/Cocteau+Twins']").text()).toBe("Cocteau Twins");
});

test("shows neighbours with match percentages", () => {
  const neighbours: NeighbourList = {
    items: [
      {
        id: 3,
        username: "carol",
        realname: "Carol",
        country: "US",
        image: null,
        match: 0.82,
        shared: [{ name: "Cocteau Twins", image: null, weight: 4 }],
      },
    ],
  };
  setApi(() => neighbours);
  const $ = renderPage(<Neighbours name="alice" />);
  expect($("p.muted").text()).toContain("user.soundalikesIntro");
  expect($("ul.userlist > li").length).toBe(1);
  expect($(".userlist").text()).toContain("user.match");
  expect($(".userlist").text()).toContain("user.matchShared");
});

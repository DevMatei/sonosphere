import { expect, test } from "bun:test";
import { load } from "cheerio";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AuthContext } from "../lib";
import type { Me } from "../../shared/auth";
import { PlayerProvider } from "../player";
import { Dismiss, FollowButton, Grid, LoveButton, RankList, TrackList, UserList } from "./lists";

(globalThis as unknown as Record<string, unknown>).localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

function render(children: ReactNode, me: Me | null = null) {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter>
          <PlayerProvider>{children}</PlayerProvider>
        </MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

const me = { id: 1, username: "owner", usernameFont: "default", cosmetics: [] } as unknown as Me;

const track = {
  id: 5,
  trackId: 6,
  title: "Northern Sky",
  artist: "Nick Drake",
  album: "Bryter Layter",
  image: null,
  duration: 221,
  playcount: 40,
  loved: 0,
  playedAt: 1_700_000_000,
};

test("an empty track list explains that there is nothing to show", () => {
  const $ = render(<TrackList items={[]} />);
  expect($(".state.empty").text()).toBe("No tracks to show yet.");
  expect($("table").length).toBe(0);
});

test("track rows link the track, artist and artwork and show counts and time", () => {
  const $ = render(
    <TrackList
      items={[track]}
      rank={1}
      count="playcount"
      time
      showDuration
      actions={() => <button type="button">Menu</button>}
      timeActions={() => <span>scrobble menu</span>}
    />
  );
  expect($("td.c-rank").text()).toBe("1");
  expect($("td.c-name a.strong").text()).toBe("Northern Sky");
  expect($("td.c-name a.strong").attr("href")).toBe("/music/Nick+Drake/_/Northern+Sky");
  expect($("td.c-name a.muted").text()).toBe("Nick Drake");
  expect($("td.c-dur").text()).toBe("3:41");
  expect($(".bar b").text()).toBe("40");
  expect($("td.c-actions button").text()).toBe("Menu");
  expect($("td.c-time .track-time-actions").text()).toBe("scrobble menu");
});

test("the now-playing row sits above history and has no play anchor", () => {
  const $ = render(
    <TrackList
      items={[track]}
      nowPlaying={{ title: "Live track", artist: "Nick Drake" }}
      time
      rowId={(row) => `row-${row.id}`}
    />
  );
  expect($("tr.now").text()).toContain("Scrobbling now");
  expect($("tr.now").text()).toContain("Live track");
  expect($("tr.now").attr("id")).toBeUndefined();
  expect($("tr#row-5").length).toBe(1);
});

test("rank lists show names, counts and the right destination", () => {
  const empty = render(<RankList items={[]} kind="artist" />);
  expect(empty(".state.empty").text()).toBe("Nothing to show for this period.");
  const $ = render(
    <RankList
      items={[
        { id: 1, name: "Nick Drake", image: null, listeners: 90, playcount: 90 },
        { id: 2, name: "Vashti Bunyan", image: null, listeners: 10, playcount: 10 },
      ]}
      kind="artist"
      count="listeners"
    />
  );
  expect(
    $("td.c-name a")
      .map((_, a) => $(a).text())
      .get()
  ).toEqual(["Nick Drake", "Vashti Bunyan"]);
  expect($("td.c-name a").first().attr("href")).toBe("/music/Nick+Drake");
  expect($(".bar b").first().text()).toBe("90");
});

test("album and tag rank lists render their own links", () => {
  const album = render(
    <RankList
      items={[{ id: 1, title: "Bryter Layter", artist: "Nick Drake", image: null, playcount: 7, listeners: 7 }]}
      kind="album"
    />
  );
  expect(album("td.c-name a.strong").attr("href")).toBe("/music/Nick+Drake/Bryter+Layter");
  expect(album("td.c-name a.muted").text()).toBe("Nick Drake");
  const tag = render(<RankList items={[{ name: "folk", count: 4 }]} kind="tag" count="count" />);
  expect(tag("td.c-name a").attr("href")).toBe("/tag/folk");
  expect(tag("td.c-art").length).toBe(0);
});

test("empty grids say so and filled grids link their cards", () => {
  expect(render(<Grid items={[]} kind="artist" />)(".state.empty").text()).toBe("Nothing to show yet.");
  const $ = render(<Grid items={[{ id: 1, name: "Nick Drake", image: null, listeners: 1200 }]} kind="artist" />);
  expect($("a.rcard-img strong").text()).toBe("Nick Drake");
  expect($("a.rcard-img").attr("href")).toBe("/music/Nick+Drake");
  expect($(".rcard-cap").text()).toContain("1,200 listeners");
});

test("love, dismiss and follow controls expose their state", () => {
  const loved = render(<LoveButton track={track} loved />);
  expect(loved("button").attr("aria-pressed")).toBe("true");
  expect(loved("button").attr("aria-label")).toBe("Unlove this track");
  const notLoved = render(<LoveButton track={track} loved={0} />);
  expect(notLoved("button").attr("aria-pressed")).toBe("false");

  const dismiss = render(<Dismiss kind="artist" id={3} />);
  expect(dismiss("button").attr("aria-pressed")).toBe("false");
  expect(dismiss("button").attr("aria-label")).toBe("Not interested");

  const followText = (username: string, following: boolean) => {
    const $ = render(<FollowButton username={username} following={following} />, me);
    return $("button")
      .map((_, button) => $(button).text())
      .get()
      .join("")
      .trim();
  };
  expect(followText("owner", true)).not.toContain("Follow");
  expect(followText("other", false)).toBe("Follow");
  expect(followText("other", true)).toBe("Following");
});

test("user lists show avatars, names, details and scrobble counts", () => {
  const $ = render(
    <UserList
      items={[
        {
          id: 2,
          username: "listener",
          usernameFont: "default",
          cosmetics: [],
          realname: "A Listener",
          country: "Portugal",
          image: null,
          playcount: 1234,
        },
      ]}
    />
  );
  expect($("a.strong").text()).toBe("listener");
  expect($("a.strong").attr("href")).toBe("/user/listener");
  expect($(".userlist").text()).toContain("A Listener · Portugal");
  expect($(".userlist").text()).toContain("1,234");
});

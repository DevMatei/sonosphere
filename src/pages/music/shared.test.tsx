import "../../test-i18n";
import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { Recommended } from "../../../shared/home";
import type { TopAlbum, TopTrack } from "../../../shared/listening";
import type { Recommendation } from "../../../shared/recommend";
import { Hero, HomeTabs, ImportPrompt, mixRecs, RemoveScrobbles } from "./shared";

function render(node: React.ReactNode) {
  return load(renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>));
}

const rec = (name: string, because: string[] = []): Recommendation => ({
  id: name.length,
  name,
  image: null,
  listeners: 10,
  because,
  reason: { kind: "similar", artists: because },
  tags: [],
  via: "similar",
});

const track = (id: number, artist: string): TopTrack => ({
  id,
  title: `Track ${id}`,
  duration: 180,
  artist,
  album: null,
  image: null,
  playcount: 1,
  listeners: 1,
  loved: 0,
});

const album = (id: number, artist: string): TopAlbum => ({
  id,
  title: `Album ${id}`,
  image: null,
  artist,
  playcount: 1,
  listeners: 1,
});

test("Hero composes art, copy, stats, actions, children and tabs", () => {
  const $ = render(
    <Hero
      banner={"a".repeat(32)}
      art={<span className="cover" />}
      kicker="Artist"
      title="Slowdive"
      sub="Shoegaze"
      stats={<span>12 listeners</span>}
      actions={<button type="button">Play</button>}
      tabs={<a href="/music/Slowdive">Overview</a>}
    >
      <p className="bio">Biography</p>
    </Hero>
  );
  expect($("h1").text()).toBe("Slowdive");
  expect($(".kicker").text()).toBe("Artist");
  expect($(".hero-sub").text()).toBe("Shoegaze");
  expect($(".stats").text()).toBe("12 listeners");
  expect($(".hero-art .cover").length).toBe(1);
  expect($(".hero-body .bio").text()).toBe("Biography");
  expect($(".hero-tabs a").attr("href")).toBe("/music/Slowdive");
  expect($(".hero-banner img").attr("src")).toBe(`/api/image/${"a".repeat(32)}`);
});

test("Hero omits optional slots that were not given", () => {
  const $ = render(<Hero title="Untitled" />);
  expect($("h1").text()).toBe("Untitled");
  expect($(".hero-banner, .hero-art, .hero-sub, .stats, .hero-tabs").length).toBe(0);
});

test("mixRecs interleaves artists, tracks and albums and honours the limit", () => {
  const data: Pick<Recommended, "artists" | "tracks" | "albums"> = {
    artists: [rec("A", ["because A"]), rec("B", ["because B"])],
    tracks: [track(1, "A"), track(2, "B"), track(3, "A"), track(4, "B")],
    albums: [album(10, "A"), album(11, "B")],
  };
  const mixed = mixRecs(data, 5);
  expect(mixed.map((r) => `${r.kind}:${"name" in r.item ? r.item.name : r.item.title}`)).toEqual([
    "artist:A",
    "track:Track 1",
    "album:Album 10",
    "artist:B",
    "track:Track 3",
  ]);
  expect(mixed[0].item.reason).toEqual({ kind: "similar", artists: ["because A"] });
  expect(mixed[1].item.reason).toBeUndefined();
  expect(mixed[2].item.reason).toBeUndefined();
  expect(mixRecs(data, 99)).toHaveLength(6);
});

test("HomeTabs marks the current tab and links the rest", () => {
  const $ = render(<HomeTabs at="tracks" />);
  expect($("a.active").text()).toBe("Tracks");
  expect($("a.active").attr("href")).toBe("/recommended?show=tracks");
  expect($("a[href='/recommended?show=albums']").text()).toBe("Albums");
});

test("ImportPrompt offers scrobbling and player connection", () => {
  const $ = render(<ImportPrompt />);
  expect($("a[href='/import']").text()).toBe("Import your scrobbles");
  expect($("a[href='/settings/applications']").text()).toBe("Connect a player");
});

test("RemoveScrobbles renders nothing without scrobbles", () => {
  const $ = render(<RemoveScrobbles scope="artist" id={1} name="Slowdive" count={0} />);
  expect($.text()).toBe("");
});

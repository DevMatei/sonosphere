import "../../test-i18n";
import { beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { PlayerProvider } from "../../player";
import type { ApiError } from "../../lib";
import type { ArtistPage as ArtistData } from "../../../shared/catalog";

Object.defineProperty(globalThis, "localStorage", {
  value: { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0 },
  configurable: true,
});

const lib = await import("../../lib");

type Reply = { data?: unknown; error?: ApiError | null };
let reply: (path: string | null) => Reply = () => ({});
const paths: (string | null)[] = [];

mock.module("../../lib", () => ({
  ...lib,
  useApi: (path: string | null) => {
    paths.push(path);
    const r = reply(path);
    return { data: r.data ?? null, error: r.error ?? null, loading: false, reload: () => {}, setData: () => {} };
  },
  useAuth: () => ({ me: null, setMe: () => {}, refresh: () => {} }),
  useTitle: () => {},
}));

const { ArtistPage } = await import("./artist");

const topTrack = {
  id: 21,
  title: "Alison",
  duration: 213,
  artist: "Slowdive",
  album: "Souvlaki",
  image: null,
  playcount: 900,
  listeners: 300,
  loved: 0,
};

const artist: ArtistData = {
  id: 5,
  name: "Slowdive",
  mbid: "mbid-artist",
  spotifyId: "spotify-artist",
  image: "a".repeat(32),
  listeners: 1200,
  playcount: 5400,
  userPlaycount: 0,
  tags: [{ name: "shoegaze", count: 4 }],
  myTags: [],
  wiki: null,
  similar: [{ id: 6, name: "Ride", image: null, match: 0.82, listeners: 700 }],
  topTracks: [topTrack],
  topAlbums: [
    {
      id: 11,
      title: "Souvlaki",
      image: null,
      releaseDate: "1993-06-17",
      artist: "Slowdive",
      listeners: 1200,
      trackCount: 10,
    },
  ],
  topSingles: [],
  latestAlbum: { id: 11, title: "Souvlaki", image: null, releaseDate: "1993-06-17", artist: "Slowdive" },
  weekTrack: null,
  albumCount: 4,
  trackCount: 40,
  imageCount: 2,
  trend: [],
  topListeners: [{ id: 7, username: "edi", realname: "Edi", country: "FR", image: null, playcount: 12 }],
  events: [
    {
      id: 8,
      title: "Slowdive live",
      venue: "Paradise",
      city: "Paris",
      country: "FR",
      startsAt: 1800000000,
      timezone: "Europe/Paris",
      timeKnown: true,
      description: "",
      url: "",
      creator: null,
      source: "manual",
      going: 3,
      interested: 1,
      status: null,
      artists: [{ name: "Slowdive", image: null }],
    },
  ],
  shoutCount: 9,
};

function render(tab: "overview" | "tracks" | "similar" = "overview") {
  return load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={["/music/Slowdive"]}>
        <PlayerProvider>
          <Routes>
            <Route path="/music/:artist" element={<ArtistPage tab={tab} />} />
          </Routes>
        </PlayerProvider>
      </MemoryRouter>
    )
  );
}

beforeEach(() => {
  paths.length = 0;
  reply = (path) => {
    if (path?.startsWith("/artist/tracks"))
      return { data: { items: [topTrack], total: 1, page: 1, limit: 50, offset: 0 } };
    if (path?.startsWith("/artist/similar")) return { data: { items: [] } };
    if (path?.startsWith("/artist")) return { data: artist };
    return {};
  };
});

test("renders the artist hero, top tracks, albums and side panels", () => {
  const $ = render();
  expect(paths).toContain("/artist?name=Slowdive");
  expect($("h1").text()).toBe("Slowdive");
  expect($(".hero").text()).toContain("1.2K");
  expect($(".hero-tabs a[href='/music/Slowdive/+tracks']").text()).toBe("Tracks");
  expect($(".hero-tabs a[href='/music/Slowdive/+wall']").text()).toBe("Wall (9)");
  expect($(".hero .card, .hero a[href='/music/Slowdive/Souvlaki']").length).toBeGreaterThan(0);
  expect($(".main").text()).toContain("Top tracks");
  expect($(".main").text()).toContain("Alison");
  expect($(".main").text()).toContain("Souvlaki");
  expect($(".main").text()).toContain("4");
  expect($(".main").text()).toContain("40");
  expect($("a[href='/music/Ride']").length).toBeGreaterThan(0);
  expect($(".side").text()).toContain("Slowdive live");
  expect($("a[href='https://musicbrainz.org/mbid/mbid-artist']").text()).toBe("MusicBrainz");
  expect($("a[href='https://open.spotify.com/artist/spotify-artist']").text()).toBe("Spotify");
});

test("the tracks tab asks for a paged range and renders the list", () => {
  const $ = render("tracks");
  expect(paths).toContain("/artist/tracks?name=Slowdive&page=1&period=overall");
  expect($(".toolbar h2").text()).toBe("Top tracks");
  expect($(".daterange").length).toBe(1);
  expect($(".chartlist tbody tr").length).toBe(1);
  expect($(".chartlist tbody").text()).toContain("Alison");
});

test("the similar tab explains when there is nothing to compare", () => {
  const $ = render("similar");
  expect(paths).toContain("/artist/similar?name=Slowdive");
  expect($(".state.empty").text()).toBe("Not enough listening data to find similar artists yet.");
});

test("shows the not-found state for a missing artist", () => {
  reply = (path) =>
    path?.startsWith("/artist")
      ? { error: Object.assign(new Error("Artist not found"), { status: 404 }) satisfies ApiError }
      : {};
  const $ = render();
  expect($(".state.error").text()).toContain("Nothing here.");
  expect($(".state.error").text()).toContain("Artist not found");
  expect($("h1").length).toBe(0);
});

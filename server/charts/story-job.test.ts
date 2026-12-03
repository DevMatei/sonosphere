import { expect, test } from "bun:test";
import en from "../../shared/i18n/en/user";
import type { Orbit, OrbitExtras } from "../../shared/orbit";
import { storyJob } from "./story-job";

const orbit: Orbit = {
  plays: 1000,
  minutes: 3000,
  artists: 100,
  tracks: 400,
  albums: 80,
  newArtists: 10,
  topArtists: [{ id: 1, name: "Ada", image: "img-ada", playcount: 400, listeners: 1 }],
  topTracks: [
    {
      id: 1,
      title: "Song",
      duration: 200,
      artist: "Ada",
      album: null,
      image: "img-song",
      playcount: 20,
      loved: 0,
      listeners: 1,
    },
  ],
  topAlbum: null,
  topShare: 0.4,
  months: Array.from({ length: 12 }, (_, i) => i),
  peakMonth: 11,
  hours: Array.from({ length: 24 }, () => 1),
  peakHour: 19,
  nightShare: 0,
  peakWeekday: 5,
  activeDays: 200,
  longestStreak: 12,
  status: "singleStar",
};
const none: OrbitExtras = { firstTrack: null, topPercent: null, twin: null };
const opts = { locale: "en" as const, words: en, name: "ada", year: 2026 };

test("cards carry translated text and image ids for the route to fill in", () => {
  const artist = storyJob("artist", orbit, { ...none, topPercent: 3 }, opts)!;
  expect(artist.title).toBe("Ada");
  expect(artist.image).toBe("img-ada");
  expect(artist.sub).toContain("40%");
  expect(artist.sub).toContain("Top 3% of listeners");
  expect(storyJob("status", orbit, none, opts)!.title).toBe("Single Star");
  expect(storyJob("minutes", orbit, none, opts)!.sub).toBe("That's 2 full days of music.");
  expect(storyJob("tracks", orbit, none, opts)!.rows![0]!.sub).toBe("Ada · 20 plays");
  expect(storyJob("month", orbit, none, opts)!.title).toBe("December");
  expect(storyJob("summary", orbit, none, opts)!.summary!.stats[1]!.value).toBe("Single Star");
});

test("the twin card only exists when there is a twin", () => {
  expect(storyJob("twin", orbit, none, opts)).toBeNull();
  const twin = storyJob(
    "twin",
    orbit,
    { ...none, twin: { username: "bob", image: null, match: 0.87, shared: ["Ada", "Blur"] } },
    opts
  )!;
  expect(twin.title).toBe("@bob");
  expect(twin.sub).toBe("87% taste match. You both keep coming back to Ada, Blur.");
});

test("someone with no plays gets no artist cards", () => {
  const empty = { ...orbit, topArtists: [], topTracks: [] };
  expect(storyJob("artist", empty, none, opts)).toBeNull();
  expect(storyJob("artists", empty, none, opts)).toBeNull();
  expect(storyJob("tracks", empty, none, opts)).toBeNull();
  expect(storyJob("summary", empty, none, opts)).toBeNull();
});

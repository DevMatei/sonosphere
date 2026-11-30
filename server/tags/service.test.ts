import { beforeEach, expect, mock, test } from "bun:test";
import type { Tag } from "../catalog/repo";
import type { TaggedArtist } from "../../shared/tags";
import type { TopAlbum, TopTrack } from "../../shared/listening";

const state = {
  calls: [] as string[],
  artists: [{ id: 7, name: "Artist", image: null, tagCount: 4, listeners: 20, playcount: 30 }] as TaggedArtist[],
  wiki: { content: "Wiki", version: 1, createdAt: 100, author: "member" },
  taggings: 9,
  taggers: 3,
  albums: [{ id: 1, title: "Album" }] as unknown as TopAlbum[],
  tracks: [{ id: 2, title: "Track" }] as unknown as TopTrack[],
  related: [{ name: "other", count: 2 }],
};

mock.module("../http", () => ({
  bad: (key: string) => {
    throw new Error(key);
  },
}));
mock.module("./repo", () => ({
  taggedArtists: async () => {
    state.calls.push("artists");
    return state.artists;
  },
  tagTally: async () => {
    state.calls.push("tally");
    return { taggings: state.taggings, taggers: state.taggers };
  },
  relatedTags: async () => {
    state.calls.push("related");
    return state.related;
  },
}));
mock.module("../wiki/repo", () => ({
  latestWiki: async () => {
    state.calls.push("wiki");
    return state.wiki;
  },
}));
mock.module("../listening/repo", () => ({
  topAlbums: async (_scope: unknown, limit: number) => {
    state.calls.push(`albums:${limit}`);
    return { items: state.albums, total: 1 };
  },
  topTracks: async (_scope: unknown, limit: number) => {
    state.calls.push(`tracks:${limit}`);
    return { items: state.tracks, total: 1 };
  },
}));
mock.module("../metadata/wanted", () => ({
  wantBare: (_kind: string, rows: unknown[]) => rows,
}));

const { tagPage } = await import("./service");

const tag = { id: 5, name: "rock", nameNorm: "rock", useCount: 9 } as Tag;

beforeEach(() => {
  state.calls = [];
});

test("a tag page starts its independent lookups together", async () => {
  const page = tagPage(tag, 7);

  expect(state.calls).toEqual(["artists", "wiki", "tally", "related"]);

  const result = await page;
  expect(state.calls).toEqual(["artists", "wiki", "tally", "related", "albums:24", "tracks:30"]);
  expect(result).toEqual({
    id: 5,
    name: "rock",
    wiki: state.wiki,
    taggings: 9,
    taggers: 3,
    artists: state.artists,
    albums: state.albums,
    tracks: state.tracks,
    related: state.related,
  });
});

test("a tag page starts both charts once the artists are known", async () => {
  await tagPage(tag, undefined);

  expect(state.calls.indexOf("albums:24")).toBeGreaterThan(state.calls.indexOf("artists"));
  expect(state.calls.indexOf("tracks:30")).toBeGreaterThan(state.calls.indexOf("artists"));
});

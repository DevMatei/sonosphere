import { beforeEach, expect, mock, test } from "bun:test";

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly key: string
  ) {
    super(key);
  }
}

const state = {
  findArtist: null as unknown,
  findAlbum: null as unknown,
  findTrack: null as unknown,
  findTag: null as unknown,
  findItem: null as unknown,
  corrected: "",
  alias: null as string[] | null,
  calls: [] as string[],
};

mock.module("../http", () => ({
  HttpError,
  bad: (key: string): never => {
    throw new HttpError(400, key);
  },
  missing: (key: string): never => {
    throw new HttpError(404, key);
  },
}));
mock.module("../corrections/service", () => ({
  correct: (artist: string, track: string) => ({ artist: state.corrected || artist, track, album: "" }),
}));
mock.module("../metadata/service", () => ({
  aliasOf: async (kind: string, names: (string | null)[]) => {
    state.calls.push(`alias:${kind}:${names.join("|")}`);
    return state.alias;
  },
}));
mock.module("./repo", () => ({
  ITEM_TYPES: ["artist", "album", "track", "tag", "user", "event", "journal"],
  findArtist: async (name: string, correctedName = name) => {
    state.calls.push(`artist:${name}:${correctedName}`);
    return state.findArtist;
  },
  findAlbum: async (artist: string, title: string) => {
    state.calls.push(`album:${artist}:${title}`);
    return state.findAlbum;
  },
  findTrack: async (artist: string, title: string, alias?: { artist: string; title: string }) => {
    state.calls.push(`track:${artist}:${title}${alias ? `:${alias.artist}:${alias.title}` : ""}`);
    return state.findTrack;
  },
  findTag: async (name: string) => {
    state.calls.push(`tag:${name}`);
    return state.findTag;
  },
  findItem: async (type: string, id: number) => {
    state.calls.push(`item:${type}:${id}`);
    return state.findItem;
  },
}));

const { requireAlbum, requireArtist, requireItem, requireTag, requireTrack } = await import("./service");

const fails = async (job: Promise<unknown>, status: number, key: string) => {
  let caught: unknown;
  try {
    await job;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(HttpError);
  expect(caught).toMatchObject({ status, key });
};

beforeEach(() => {
  state.findArtist = null;
  state.findAlbum = null;
  state.findTrack = null;
  state.findTag = null;
  state.findItem = null;
  state.corrected = "";
  state.alias = null;
  state.calls = [];
});

test("requireArtist returns an exact match without asking for an alias", async () => {
  const artist = { id: 3, name: "Radiohead" };
  state.findArtist = artist;

  expect((await requireArtist("Radiohead")) as unknown).toBe(artist);
  expect(state.calls).toEqual(["artist:Radiohead:Radiohead"]);
});

test("requireArtist tries the correction before a cached alias", async () => {
  const artist = { id: 3, name: "The Beatles" };
  state.corrected = "The Beatles";
  state.findArtist = null;
  state.alias = ["The Beatles"];

  const lookup = requireArtist("beatles");
  state.findArtist = artist;
  expect((await lookup) as unknown).toBe(artist);
  expect(state.calls).toEqual(["artist:beatles:The Beatles", "alias:artist:beatles", "artist:The Beatles:The Beatles"]);
});

test("requireArtist follows an alias and reports a name it cannot resolve", async () => {
  const artist = { id: 3, name: "The Beatles" };
  state.findArtist = null;
  state.alias = ["The Beatles"];
  const lookup = requireArtist("the beatles");
  state.findArtist = artist;
  expect((await lookup) as unknown).toBe(artist);

  state.findArtist = null;
  state.alias = null;
  await fails(requireArtist("nobody"), 404, "artistNotFound");
  expect(state.calls).toEqual([
    "artist:the beatles:the beatles",
    "alias:artist:the beatles",
    "artist:The Beatles:The Beatles",
    "artist:nobody:nobody",
    "alias:artist:nobody",
  ]);
});

test("requireAlbum resolves a corrected pair through an alias", async () => {
  const album = { id: 8, title: "OK Computer" };
  state.findAlbum = null;
  state.alias = ["Radiohead", "OK Computer"];
  const lookup = requireAlbum("radiohead", "ok computer");
  state.findAlbum = album;

  expect((await lookup) as unknown).toBe(album);
  expect(state.calls).toEqual([
    "album:radiohead:ok computer",
    "alias:album:radiohead|ok computer",
    "album:Radiohead:OK Computer",
  ]);
});

test("a repeated album alias does not count as a full replacement", async () => {
  state.findAlbum = null;
  state.alias = ["Radiohead"];

  await fails(requireAlbum("radiohead", "ok computer"), 404, "albumNotFound");
  expect(state.calls).toEqual(["album:radiohead:ok computer", "alias:album:radiohead|ok computer"]);
});

test("requireTrack resolves through an alias and reports a missing track", async () => {
  const track = { id: 9, title: "Karma Police" };
  state.findTrack = null;
  state.alias = ["Radiohead", "Karma Police"];
  const lookup = requireTrack("radiohead", "karma police");
  state.findTrack = track;
  expect((await lookup) as unknown).toBe(track);

  state.findTrack = null;
  state.alias = null;
  await fails(requireTrack(null, null), 404, "trackNotFound");
  expect(state.calls).toEqual([
    "alias:track:radiohead|karma police",
    "track:radiohead:karma police:Radiohead:Karma Police",
    "alias:track:|",
    "track::",
  ]);
});

test("requireTag normalizes through the repository and rejects an unknown tag", async () => {
  const tag = { id: 4, name: "shoegaze" };
  state.findTag = tag;
  expect((await requireTag("Shoegaze")) as unknown).toBe(tag);
  expect(state.calls).toEqual(["tag:Shoegaze"]);

  state.findTag = null;
  await fails(requireTag(null), 404, "tagNotFound");
});

test("requireItem returns the row together with its type", async () => {
  const row = { id: 5, name: "Portishead" };
  state.findItem = row;

  expect((await requireItem("artist", "5")) as unknown).toEqual({ type: "artist", row });
  expect(state.calls).toEqual(["item:artist:5"]);
});

test("requireItem refuses an unknown type before reading the database", async () => {
  await fails(requireItem("playlist", 1), 400, "invalidItemType");
  await fails(requireItem("artist", 1, ["album"] as const), 400, "invalidItemType");
  expect(state.calls).toEqual([]);
});

test("requireItem refuses ids that are not safe integers", async () => {
  for (const id of ["abc", "1.5", Number.MAX_SAFE_INTEGER + 1]) {
    await fails(requireItem("artist", id), 404, "itemNotFound");
  }
  expect(state.calls).toEqual([]);
});

test("requireItem coerces empty ids to zero and reports the missing row", async () => {
  for (const id of ["", null]) await fails(requireItem("artist", id), 404, "itemNotFound");
  expect(state.calls).toEqual(["item:artist:0", "item:artist:0"]);
});

test("requireItem reports an absent row", async () => {
  await fails(requireItem("album", 99), 404, "itemNotFound");
  expect(state.calls).toEqual(["item:album:99"]);
});

import { beforeEach, expect, mock, test } from "bun:test";

type Call = { text: string; params: unknown[] };

const state = {
  calls: [] as Call[],
  responses: [] as unknown[][],
  failure: null as unknown,
  url: "",
};

const run = (text: string, params: unknown[]) => {
  state.calls.push({ text, params });
  if (state.failure) return Promise.reject(state.failure);
  return Promise.resolve(state.responses.shift() ?? []);
};

class Fragment {
  constructor(
    readonly text: string,
    readonly params: unknown[]
  ) {}

  then<TResult1 = unknown[], TResult2 = never>(
    onfulfilled?: ((value: unknown[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return run(this.text, this.params).then(onfulfilled, onrejected);
  }

  toString() {
    return this.text;
  }
}

type Sql = {
  (strings: TemplateStringsArray, ...values: unknown[]): Fragment;
  (identifier: string | unknown[]): unknown;
  unsafe: (text: string, params: unknown[]) => Fragment;
};

const sql = ((first: unknown, ...values: unknown[]) => {
  if (Array.isArray(first) && "raw" in first) {
    const strings = first as unknown as TemplateStringsArray;
    const params: unknown[] = [];
    let text = strings[0]!;
    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      if (value instanceof Fragment) {
        text += value.text;
        params.push(...value.params);
      } else {
        text += (Array.isArray(value) ? value.join(",") : String(value)) + strings[i + 1]!;
        params.push(value);
        continue;
      }
      text += strings[i + 1]!;
    }
    return new Fragment(text, params);
  }
  return first;
}) as Sql;
sql.unsafe = (text, params) => new Fragment(text, params);

mock.module("postgres", () => ({
  default: (url: string) => {
    state.url = url;
    return sql;
  },
}));

const load = async (tag: string) => (await import(`./mbdb?${tag}`)) as typeof import("./mbdb");

const saved = process.env.MBDB_URL;
delete process.env.MBDB_URL;
const unset = await load("unset");
process.env.MBDB_URL = "postgres://fixture/mb";
const mbdb = await load("set");
if (saved === undefined) delete process.env.MBDB_URL;
else process.env.MBDB_URL = saved;

const mbid = "11111111-1111-1111-1111-111111111111";

beforeEach(() => {
  state.calls = [];
  state.responses = [];
  state.failure = null;
});

test("the module reports a configured copy", () => {
  expect(state.url).toBe("postgres://fixture/mb");
  expect(mbdb.mbdbOn).toBe(true);
  expect(mbdb.available()).toBe(true);
});

test("without MBDB_URL the lookups report that the copy is not configured", async () => {
  expect(unset.mbdbOn).toBe(false);
  expect(unset.available()).toBe(false);
  await expect(unset.artist("Artist")).rejects.toThrow("MBDB_URL is not set");
  expect(() => unset.pause(new Error("no copy"))).not.toThrow();
});

test("artist maps the best row and tidies MusicBrainz punctuation", async () => {
  state.responses = [[{ mbid, name: "Don’t Stop", alias: null }]];

  expect(await mbdb.artist("Don't Stop")).toEqual({ mbid, name: "Don't Stop" });

  const [query] = state.calls;
  expect(query!.text).toContain("WITH hits");
  expect(query!.text).toContain("artist_alias");
  expect(query!.text).toContain("ORDER BY");
  expect(query!.params).toContain("Don't Stop");
});

test("artist shows the alias that matched a latin spelling", async () => {
  state.responses = [[{ mbid, name: "青葉市子", alias: "Ichiko Aoba" }]];

  expect(await mbdb.artist("ichiko aoba")).toEqual({ mbid, name: "Ichiko Aoba" });
});

test("artist keeps its own non-latin name when that was typed", async () => {
  state.responses = [[{ mbid, name: "青葉市子", alias: "Ichiko Aoba" }]];

  expect(await mbdb.artist("青葉市子")).toEqual({ mbid, name: "青葉市子" });
});

test("artist returns null when nothing matches", async () => {
  expect(await mbdb.artist("Unknown")).toBeNull();
});

test("artist passes a database failure on", async () => {
  state.failure = new Error("database down");
  await expect(mbdb.artist("Artist")).rejects.toThrow("database down");
});

test("knownArtists returns the names MusicBrainz knows", async () => {
  state.responses = [[{ name: "Artist" }, { name: "Other" }]];

  expect(await mbdb.knownArtists(["Artist", "Other", "Unknown"])).toEqual(new Set(["Artist", "Other"]));
  expect(state.calls[0]!.text).toContain("unnest(");
  expect(state.calls[0]!.params).toContainEqual(["Artist", "Other", "Unknown"]);
});

test("firstCredits maps each recording to its first credited artist", async () => {
  state.responses = [
    [
      { recording: "rec-1", mbid, name: "Artist" },
      { recording: "rec-2", mbid: "22222222-2222-2222-2222-222222222222", name: "Other" },
    ],
  ];

  expect(await mbdb.firstCredits(["rec-1", "rec-2"])).toEqual(
    new Map([
      ["rec-1", { mbid, name: "Artist" }],
      ["rec-2", { mbid: "22222222-2222-2222-2222-222222222222", name: "Other" }],
    ])
  );
});

test("creditsAny short-circuits with no recordings", async () => {
  expect(await mbdb.creditsAny([], mbid)).toBe(false);
  expect(state.calls).toHaveLength(0);
});

test("creditsAny reports the credited flag", async () => {
  state.responses = [[{ credited: true }]];
  expect(await mbdb.creditsAny(["rec-1"], mbid)).toBe(true);

  state.responses = [[{ credited: false }]];
  expect(await mbdb.creditsAny(["rec-1"], mbid)).toBe(false);

  expect(state.calls[0]!.text).toContain("EXISTS");
  expect(state.calls[0]!.params).toContainEqual(["rec-1"]);
});

test("artistComment tidies and trims the disambiguation", async () => {
  state.responses = [[{ comment: "  ‘Japanese’ band  " }]];

  expect(await mbdb.artistComment(mbid)).toBe("'Japanese' band");

  state.responses = [[]];
  expect(await mbdb.artistComment(mbid)).toBe("");
});

test("searchArtists reranks the rows by releases and reports aliases", async () => {
  state.responses = [
    [
      {
        id: 3,
        mbid: "mb-3",
        name: "Radiohead",
        key: "radiohead",
        alias: null,
        akey: null,
        releases: 10,
        spotify: true,
        k: "radio",
      },
      {
        id: 2,
        mbid: "mb-2",
        name: "青葉市子",
        key: "青葉市子",
        alias: "Ichiko Aoba",
        akey: "ichiko aoba",
        releases: 5,
        spotify: false,
        k: "radio",
      },
      {
        id: 1,
        mbid: "mb-1",
        name: "Radio Dept",
        key: "radio dept",
        alias: "The Radio Dept",
        akey: "the radio dept",
        releases: 2,
        spotify: false,
        k: "radio",
      },
    ],
  ];

  expect(await mbdb.searchArtists("radio")).toEqual([
    { mbid: "mb-3", name: "Radiohead", key: "radiohead", viaAlias: false, releases: 10, spotify: true },
    { mbid: "mb-2", name: "Ichiko Aoba", key: "ichiko aoba", viaAlias: true, releases: 5, spotify: false },
    { mbid: "mb-1", name: "Radio Dept", key: "radio dept", viaAlias: false, releases: 2, spotify: false },
  ]);
  expect(state.calls[0]!.text).toContain("artist_top");
  expect(state.calls[0]!.text).toContain("artist_alias");
});

test("searchArtists caps the result at sixty", async () => {
  state.responses = [
    Array.from({ length: 70 }, (_, i) => ({
      id: i + 1,
      mbid: `mb-${i + 1}`,
      name: `Artist ${i + 1}`,
      key: `artist ${i + 1}`,
      alias: null,
      akey: null,
      releases: i,
      spotify: false,
      k: "artist",
    })),
  ];

  const hits = await mbdb.searchArtists("artist");

  expect(hits).toHaveLength(60);
  expect(hits[0]!.releases).toBe(69);
});

test("artistHit uses a matching alias and reports the loose key", () => {
  const hit = mbdb.artistHit(
    {
      mbid,
      name: "The Beatles",
      aliases: ["Beatles"],
      pop: 12,
      spotify: true,
    },
    "beatles"
  );

  expect(hit).toEqual({
    mbid,
    name: "The Beatles",
    key: "beatles",
    viaAlias: false,
    releases: 12,
    spotify: true,
  });

  expect(
    mbdb.artistHit(
      {
        mbid,
        name: "青葉市子",
        aliases: ["Ichiko Aoba"],
        pop: 3,
        spotify: false,
      },
      "ichiko"
    )
  ).toEqual({ mbid, name: "Ichiko Aoba", key: "ichiko aoba", viaAlias: true, releases: 3, spotify: false });
});

test("artistHit understands spelled-out numbers and a non-latin fallback", () => {
  expect(mbdb.artistHit({ mbid, name: "2 Phones", aliases: null, pop: 1, spotify: false }, "two phones")).toEqual({
    mbid,
    name: "2 Phones",
    key: "2 phones",
    viaAlias: false,
    releases: 1,
    spotify: false,
  });

  expect(
    mbdb.artistHit({ mbid, name: "青葉市子", aliases: ["Ichiko Aoba"], pop: 1, spotify: false }, "unknown").name
  ).toBe("Ichiko Aoba");
});

test("titleHit tidies the title and artist and defaults the duration", () => {
  expect(mbdb.titleHit({ name: "Don’t Stop", artist: "The ‘Band’", pop: 4 })).toEqual({
    title: "Don't Stop",
    artist: "The 'Band'",
    n: 4,
    seconds: 0,
  });
});

test("searchTracks maps titles, artists and durations", async () => {
  state.responses = [[{ title: "Song", artist: "Artist", n: 3, length: 215_000 }]];

  expect(await mbdb.searchTracks("song")).toEqual([{ title: "Song", artist: "Artist", n: 3, seconds: 215 }]);

  expect(state.calls[0]!.text).toContain("recording_top");
  expect(state.calls[0]!.text).toContain("UNION");
});

test("searchAlbums maps release-group rows and leaves the duration empty", async () => {
  state.responses = [[{ title: "Album", artist: "Artist", n: 2 }]];

  expect(await mbdb.searchAlbums("album")).toEqual([{ title: "Album", artist: "Artist", n: 2, seconds: 0 }]);

  expect(state.calls[0]!.text).toContain("release_group");
  expect(state.calls[0]!.text).toContain("'Album'");
});

test("spotifyId returns the linked id or null", async () => {
  state.responses = [[{ spotify: "sp-1" }]];
  expect(await mbdb.spotifyId(mbid)).toBe("sp-1");

  state.responses = [[]];
  expect(await mbdb.spotifyId(mbid)).toBeNull();
});

test("album maps the chosen release group", async () => {
  state.responses = [
    [
      {
        mbid,
        title: "Don’t Stop",
        artist: "Artist",
        date: "2001-01-01",
        type: "Album",
        plain: true,
        releases: 2,
      },
    ],
  ];

  expect(await mbdb.album("Artist", "Don't Stop")).toEqual({
    mbid,
    title: "Don't Stop",
    artist: "Artist",
    date: "2001-01-01",
    type: "Album",
  });

  expect(state.calls[0]!.text).toContain("rg.key = mbkey");
  expect(state.calls[0]!.params).toEqual(["Artist", "Don't Stop"]);
});

test("album retries without a featured artist in the title", async () => {
  state.responses = [
    [],
    [
      {
        mbid,
        title: "Song",
        artist: "Artist",
        date: null,
        type: "Single",
        plain: true,
        releases: 1,
      },
    ],
  ];

  expect(await mbdb.album("Artist", "Song (feat. Guest)")).toEqual({
    mbid,
    title: "Song",
    artist: "Artist",
    date: null,
    type: "Single",
  });

  expect(state.calls).toHaveLength(2);
  expect(state.calls[1]!.params).toEqual(["Artist", "Song"]);
});

test("album returns null when neither spelling is known", async () => {
  expect(await mbdb.album("Artist", "Song (feat. Guest)")).toBeNull();
  expect(state.calls).toHaveLength(2);
});

test("releaseGroupOf maps a release to its group", async () => {
  state.responses = [[{ gid: mbid }]];
  expect(await mbdb.releaseGroupOf("release")).toBe(mbid);

  state.responses = [[]];
  expect(await mbdb.releaseGroupOf("release")).toBeNull();
});

test("releaseTypes maps ids to their primary type, empty when missing", async () => {
  state.responses = [
    [
      { mbid: "a", type: "Album" },
      { mbid: "b", type: "" },
    ],
  ];

  expect(await mbdb.releaseTypes(["a", "b"])).toEqual(
    new Map([
      ["a", "Album"],
      ["b", ""],
    ])
  );
  expect(state.calls[0]!.params).toContainEqual(["a", "b"]);
});

test("discography maps albums and drops an empty title", async () => {
  state.responses = [
    [
      { mbid: "a", title: "First", artist: "Artist", date: "2000", type: "Album", plain: true, releases: 1 },
      { mbid: "b", title: "", artist: "Artist", date: null, type: "EP", plain: true, releases: 1 },
    ],
  ];

  expect(await mbdb.discography(mbid)).toEqual([
    { mbid: "a", title: "First", artist: "Artist", date: "2000", type: "Album" },
  ]);
});

test("recordingOf returns null before querying recordings without a matching credit", async () => {
  expect(await mbdb.recordingOf("Artist", "Song")).toBeNull();
  expect(state.calls).toHaveLength(1);
});

test("recordingOf maps the most played recording", async () => {
  state.responses = [[{ id: 3 }], [{ mbid, title: "Don’t Stop", artist: "Artist", artistMbid: "artist-mbid" }]];

  expect(await mbdb.recordingOf("Artist", "Don't Stop")).toEqual({
    mbid,
    title: "Don't Stop",
    artist: "Artist",
    artistMbid: "artist-mbid",
  });
  expect(state.calls[1]!.text).toContain("recording_top");
  expect(state.calls[1]!.params).toContainEqual([3]);
});

const sentRecording = { artist: "Uploader", title: "Artist - Don't Stop" };
const splitRecording = { artist: "Artist", title: "Don't Stop" };

test("recordingCorrection checks both pairs in two queries and returns the credited names", async () => {
  state.responses = [[{ split: [3], sent: [7] }], [{ title: "Don’t Stop", artist: "Credited Artist" }]];

  expect(await mbdb.recordingCorrection(sentRecording, splitRecording)).toEqual({
    title: "Don't Stop",
    artist: "Credited Artist",
  });
  expect(state.calls).toHaveLength(2);
  const [credits, recordings] = state.calls;
  expect(credits!.params).toContain(splitRecording.artist);
  expect(credits!.params).toContain(sentRecording.artist);
  expect(recordings!.params).toEqual([
    [3],
    splitRecording.title,
    splitRecording.title,
    splitRecording.title,
    [7],
    sentRecording.title,
    sentRecording.title,
    sentRecording.title,
  ]);
  expect(recordings!.text).toContain("AND NOT EXISTS (SELECT 1");
  expect(recordings!.text).toContain("ORDER BY rt.n DESC LIMIT 1");
});

test("recordingCorrection preserves the submitted names when the guarded query returns no row", async () => {
  state.responses = [[{ split: [3], sent: [7] }], []];

  expect(await mbdb.recordingCorrection(sentRecording, splitRecording)).toBeNull();
  expect(state.calls).toHaveLength(2);
});

test("recordingCorrection can rewrite when the submitted artist has no credits", async () => {
  state.responses = [[{ split: [3], sent: [] }], [{ title: "Don't Stop", artist: "Artist" }]];

  expect(await mbdb.recordingCorrection(sentRecording, splitRecording)).toEqual(splitRecording);
  expect(state.calls).toHaveLength(2);
  expect(state.calls[1]!.text).not.toContain("NOT EXISTS");
});

test("recordingCorrection does not query recordings without a split artist credit", async () => {
  state.responses = [[{ split: [], sent: [7] }]];

  expect(await mbdb.recordingCorrection(sentRecording, splitRecording)).toBeNull();
  expect(state.calls).toHaveLength(1);
});

test("track returns null when the artist has no recording with that title", async () => {
  expect(await mbdb.track("Artist", "Song")).toBeNull();
});

test("track picks the first album an official recording appeared on", async () => {
  state.responses = [
    [{ id: 1, name: "Song", length: 200_000, comment: "", video: false, artist: "Artist" }],
    [{ recording: 1, mbid, title: "Album", type: "Album", date: "2001-06-01" }],
  ];

  expect(await mbdb.track("Artist", "Song")).toEqual({
    title: "Song",
    artist: "Artist",
    seconds: 200,
    album: { mbid, title: "Album", artist: "Artist", date: "2001-06-01", type: "Album" },
  });
});

test("track prefers an EP to an album that came out years later", async () => {
  state.responses = [
    [{ id: 1, name: "Song", length: 200_000, comment: "", video: false, artist: "Artist" }],
    [
      { recording: 1, mbid: "album", title: "Album", type: "Album", date: "2005-01-01" },
      { recording: 1, mbid: "ep", title: "EP", type: "EP", date: "2000-01-01" },
    ],
  ];

  expect((await mbdb.track("Artist", "Song"))?.album?.mbid).toBe("ep");
});

test("track accepts an album within two years of the first release", async () => {
  state.responses = [
    [{ id: 1, name: "Song", length: 200_000, comment: "", video: false, artist: "Artist" }],
    [
      { recording: 1, mbid: "album", title: "Album", type: "Album", date: "2001-01-01" },
      { recording: 1, mbid: "single", title: "Single", type: "Single", date: "1999-01-01" },
    ],
  ];

  expect((await mbdb.track("Artist", "Song"))?.album?.mbid).toBe("album");
});

test("track leaves the album out when no official release carries it", async () => {
  state.responses = [[{ id: 1, name: "Song", length: 200_000, comment: "", video: false, artist: "Artist" }], []];

  expect(await mbdb.track("Artist", "Song")).toEqual({
    title: "Song",
    artist: "Artist",
    seconds: 200,
    album: null,
  });
});

test("track falls back past live takes and videos", async () => {
  state.responses = [
    [
      { id: 1, name: "Song (live)", length: 210_000, comment: "live, 1994", video: false, artist: "Artist" },
      { id: 2, name: "Song", length: 220_000, comment: "", video: true, artist: "Artist" },
      { id: 3, name: "Song", length: null, comment: "explicit", video: false, artist: "Artist" },
    ],
    [],
  ];

  expect(await mbdb.track("Artist", "Song")).toEqual({
    title: "Song",
    artist: "Artist",
    seconds: 0,
    album: null,
  });
  expect(state.calls).toHaveLength(2);
});

test("track borrows a duration from another studio take", async () => {
  state.responses = [
    [
      { id: 1, name: "Song", length: null, comment: "", video: false, artist: "Artist" },
      { id: 2, name: "Song", length: 123_000, comment: "", video: false, artist: "Artist" },
    ],
    [],
  ];

  expect((await mbdb.track("Artist", "Song"))?.seconds).toBe(123);
});

test("track retries without a featured artist in the title", async () => {
  state.responses = [[], [{ id: 1, name: "Song", length: 200_000, comment: "", video: false, artist: "Artist" }], []];

  expect(await mbdb.track("Artist", "Song (feat. Guest)")).toEqual({
    title: "Song",
    artist: "Artist",
    seconds: 200,
    album: null,
  });
  expect(state.calls).toHaveLength(3);
});

test("trackList is empty when the release group has no official release", async () => {
  expect(await mbdb.trackList(mbid)).toEqual([]);
  expect(state.calls).toHaveLength(1);
});

test("trackList maps the first release, skipping video discs and empty titles", async () => {
  state.responses = [
    [{ id: 9 }],
    [
      { name: "Don’t Stop", length: 200_000 },
      { name: "", length: 100_000 },
      { name: "Short", length: null },
    ],
  ];

  expect(await mbdb.trackList(mbid)).toEqual([
    { title: "Don't Stop", seconds: 200 },
    { title: "Short", seconds: 0 },
  ]);
  expect(state.calls[1]!.text).toContain("dvd|blu-ray|video");
  expect(state.calls[1]!.params).toEqual([9]);
});

test("events returns no rows as an empty list", async () => {
  expect(await mbdb.events("2026-01-01", "2026-12-31")).toEqual([]);
});

test("events maps shows and fills an empty lineup", async () => {
  state.responses = [
    [
      {
        gid: "gid-1",
        name: "Don’t Stop",
        date: "2026-05-01",
        time: "20:00",
        festival: false,
        venue: "Venue",
        city: "Berlin",
        country: "Germany",
        lat: 1,
        lon: 2,
        lineup: [{ mbid, name: "The ‘Band’" }],
      },
      {
        gid: "gid-2",
        name: "Show",
        date: "2026-05-02",
        time: null,
        festival: true,
        venue: null,
        city: null,
        country: null,
        lat: null,
        lon: null,
        lineup: null,
      },
    ],
  ];

  expect(await mbdb.events("2026-05-01", "2026-05-31")).toEqual([
    {
      gid: "gid-1",
      name: "Don't Stop",
      date: "2026-05-01",
      time: "20:00",
      festival: false,
      venue: "Venue",
      city: "Berlin",
      country: "Germany",
      lat: 1,
      lon: 2,
      lineup: [{ mbid, name: "The 'Band'" }],
    },
    {
      gid: "gid-2",
      name: "Show",
      date: "2026-05-02",
      time: null,
      festival: true,
      venue: null,
      city: null,
      country: null,
      lat: null,
      lon: null,
      lineup: [],
    },
  ]);
});

test("events filters by artist only when asked", async () => {
  await mbdb.events("2026-01-01", "2026-12-31", [mbid]);

  expect(state.calls[0]!.text).toContain("event_artist_x");
  expect(state.calls[0]!.params).toContainEqual([mbid]);
});

test("isConnectionError recognises network and pool failures", () => {
  expect(mbdb.isConnectionError(Object.assign(new Error("reset"), { code: "ECONNRESET" }))).toBe(true);
  expect(mbdb.isConnectionError({ code: "CONNECT_TIMEOUT" })).toBe(true);
  expect(mbdb.isConnectionError({ code: "CONNECTION_DESTROYED" })).toBe(true);
  expect(mbdb.isConnectionError(new Error("query failed"))).toBe(false);
  expect(mbdb.isConnectionError({ code: "23505" })).toBe(false);
});

test("pause rests the copy for a minute", () => {
  expect(mbdb.available()).toBe(true);

  mbdb.pause(new Error("connection lost"));

  expect(mbdb.available()).toBe(false);
  expect(() => mbdb.pause(new Error("again"))).not.toThrow();
});

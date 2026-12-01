import { beforeEach, expect, mock, test } from "bun:test";

const state = {
  available: false,
  known: new Set<string>(),
  failure: null as unknown,
  connectionError: false,
  asked: [] as string[][],
  paused: [] as unknown[],
  captured: [] as unknown[],
};

mock.module("@sentry/bun", () => ({
  captureException: (error: unknown) => {
    state.captured.push(error);
  },
}));
mock.module("../metadata/mbdb", () => ({
  available: () => state.available,
  knownArtists: async (names: string[]) => {
    state.asked.push(names);
    if (state.failure) throw state.failure;
    return new Set(names.filter((name) => state.known.has(name)));
  },
  isConnectionError: () => state.connectionError,
  pause: (error: unknown) => {
    state.paused.push(error);
  },
}));

const { billing } = await import("./billing");

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

// Warm the background cache with a first pass, as later scrobbles would.
const warm = async (...credits: [string, string][]) => {
  for (const [artist, track] of credits) await billing(artist, track);
  await settle();
};

beforeEach(() => {
  state.available = false;
  state.known = new Set();
  state.failure = null;
  state.connectionError = false;
  state.asked = [];
  state.paused = [];
  state.captured = [];
});

test("a featured artist splits even when MusicBrainz cannot be asked", async () => {
  expect(await billing("Toby Fox feat. Camellia", "Song")).toEqual({
    artist: "Toby Fox",
    guests: ["Camellia"],
  });
  expect(state.asked).toEqual([]);
});

test("a bare joint credit stays whole without MusicBrainz", async () => {
  expect(await billing("Bladee & Ecco2K", "")).toEqual({ artist: "Bladee & Ecco2K", guests: [] });
});

test("a whole artist known to MusicBrainz keeps a featured name together", async () => {
  state.available = true;
  state.known = new Set(["ROUND TABLE featuring Nino"]);
  await warm(["ROUND TABLE featuring Nino", "Song"]);

  expect(await billing("ROUND TABLE featuring Nino", "Song")).toEqual({
    artist: "ROUND TABLE featuring Nino",
    guests: [],
  });
});

test("a joint credit splits when MusicBrainz knows every act", async () => {
  state.available = true;
  state.known = new Set(["Artist One", "Artist Two"]);
  await warm(["Artist One & Artist Two", ""]);

  expect(await billing("Artist One & Artist Two", "")).toEqual({
    artist: "Artist One",
    guests: ["Artist Two"],
  });
});

test("a joint credit stays whole when only the combined name is known", async () => {
  state.available = true;
  state.known = new Set(["Simon & Garfunkel"]);
  await warm(["Simon & Garfunkel", ""]);

  expect(await billing("Simon & Garfunkel", "")).toEqual({ artist: "Simon & Garfunkel", guests: [] });
});

test("a joint credit stays whole when one part is unknown", async () => {
  state.available = true;
  state.known = new Set(["Known One"]);
  await warm(["Known One & Unknown Two", ""]);

  expect(await billing("Known One & Unknown Two", "")).toEqual({
    artist: "Known One & Unknown Two",
    guests: [],
  });
});

test("company names are never split", async () => {
  state.available = true;
  state.known = new Set(["Willie Nelson", "Family"]);

  expect(await billing("Willie Nelson & Family", "")).toEqual({
    artist: "Willie Nelson & Family",
    guests: [],
  });
  expect(state.asked).toEqual([]);
});

test("a comma pair known as one act stays together", async () => {
  state.available = true;
  state.known = new Set(["Choir of King's College, Cambridge"]);
  await warm(["Choir of King's College, Cambridge", ""]);

  expect(await billing("Choir of King's College, Cambridge", "")).toEqual({
    artist: "Choir of King's College, Cambridge",
    guests: [],
  });
});

test("a repeated list tag collapses to a single artist", async () => {
  state.available = true;
  state.known = new Set(["Kanye West"]);
  await warm(["Kanye West; Kanye West", ""]);

  expect(await billing("Kanye West; Kanye West", "")).toEqual({ artist: "Kanye West", guests: [] });
});

test("a feature in the title credits the guest", async () => {
  state.available = true;

  expect(await billing("Aphex Twin", "Windowlicker (feat. Guest Z)")).toEqual({
    artist: "Aphex Twin",
    guests: ["Guest Z"],
  });
});

test("a bracketed with credit in the title is credited", async () => {
  state.available = true;

  expect(await billing("Artist C", "Song [with Guest C]")).toEqual({
    artist: "Artist C",
    guests: ["Guest C"],
  });
});

test("a guest named in the artist and title is credited once", async () => {
  state.available = true;

  expect(await billing("Artist A feat. Guest B", "Song (feat. Guest B)")).toEqual({
    artist: "Artist A",
    guests: ["Guest B"],
  });
});

test("guest names are de-duplicated case-insensitively", async () => {
  state.available = true;

  expect(await billing("Artist D feat. guest d", "Song (feat. Guest D)")).toEqual({
    artist: "Artist D",
    guests: ["guest d"],
  });
});

test("a connection error pauses MusicBrainz and keeps the featured split", async () => {
  state.available = true;
  state.failure = new Error("connection lost");
  state.connectionError = true;
  const logged = console.error;
  console.error = () => {};
  try {
    expect(await billing("Conn Artist feat. Conn Guest", "")).toEqual({
      artist: "Conn Artist",
      guests: ["Conn Guest"],
    });
    await settle();
  } finally {
    console.error = logged;
  }
  expect(state.paused.length).toBeGreaterThan(0);
  expect(state.captured).toEqual([]);
});

test("another lookup failure is reported and still returns a billing", async () => {
  state.available = true;
  state.failure = new Error("bad response");
  state.connectionError = false;
  const logged = console.error;
  console.error = () => {};
  try {
    expect(await billing("Other Artist feat. Other Guest", "")).toEqual({
      artist: "Other Artist",
      guests: ["Other Guest"],
    });
    await settle();
  } finally {
    console.error = logged;
  }
  expect(state.captured).toHaveLength(1);
  expect(state.paused).toEqual([]);
});

test("known artists are remembered between calls", async () => {
  state.available = true;
  state.known = new Set(["Cache One", "Cache Two"]);
  await warm(["Cache One & Cache Two", ""]);
  const asked = state.asked.length;
  expect(asked).toBeGreaterThan(0);

  state.available = false;
  expect(await billing("cache one & CACHE TWO", "")).toEqual({ artist: "cache one", guests: ["CACHE TWO"] });
  expect(state.asked).toHaveLength(asked);
});

test("plain credits need no artist lookup", async () => {
  state.available = true;
  expect(await billing("Solo Artist", "Song")).toEqual({ artist: "Solo Artist", guests: [] });
  expect(state.asked).toEqual([]);
});

test("concurrent credits batch their lead, guest and title candidates", async () => {
  state.available = true;
  state.known = new Set(["Batch Lead", "Batch Partner", "Choir of Example, City", "Batch Guest", "Title Guest"]);
  await Promise.all([
    billing(
      "Batch Lead & Batch Partner feat. Choir of Example, City & Batch Guest",
      "Song (feat. Title Guest & Batch Partner)"
    ),
    billing("Batch Lead & Batch Guest", ""),
  ]);
  await settle();
  expect(state.asked).toHaveLength(1);
  expect(state.asked[0]!.filter((name) => name === "Batch Lead")).toHaveLength(1);

  expect(
    await billing(
      "Batch Lead & Batch Partner feat. Choir of Example, City & Batch Guest",
      "Song (feat. Title Guest & Batch Partner)"
    )
  ).toEqual({
    artist: "Batch Lead",
    guests: ["Batch Partner", "Choir of Example, City", "Batch Guest", "Title Guest"],
  });
});

test("failed lookups are retried and fill the cache after a success", async () => {
  state.available = true;
  state.connectionError = true;
  state.failure = new Error("connection lost");
  state.known = new Set(["Retry One", "Retry Two"]);
  const logged = console.error;
  console.error = () => {};
  try {
    expect(await billing("Retry One & Retry Two", "")).toEqual({ artist: "Retry One & Retry Two", guests: [] });
    await settle();
  } finally {
    console.error = logged;
  }
  expect(state.asked).toHaveLength(1);
  expect(state.paused).toHaveLength(1);

  state.failure = null;
  expect(await billing("Retry One & Retry Two", "")).toEqual({ artist: "Retry One & Retry Two", guests: [] });
  await settle();
  expect(state.asked).toHaveLength(2);
  expect(await billing("Retry One & Retry Two", "")).toEqual({ artist: "Retry One", guests: ["Retry Two"] });
});

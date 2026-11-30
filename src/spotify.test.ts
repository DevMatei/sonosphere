import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { artId, isTrack, openSpotify, resetSpotifyToken, type SdkState, type SdkTrack } from "./spotify";

type Listener = (event: never) => void;

class FakePlayer {
  static last: FakePlayer | undefined;
  readonly options: { name: string; volume?: number };
  readonly listeners = new Map<string, Listener[]>();
  paused = 0;
  toggled = 0;
  seeks: number[] = [];
  disconnected = false;
  state: SdkState | null = null;

  constructor(options: { name: string; volume?: number }) {
    this.options = options;
    FakePlayer.last = this;
  }

  addListener(event: string, cb: Listener) {
    const list = this.listeners.get(event) ?? [];
    list.push(cb);
    this.listeners.set(event, list);
    if (event === "ready") setTimeout(() => cb({ device_id: "device-1" } as never), 0);
    return true;
  }

  emit(event: string, value?: unknown) {
    for (const cb of this.listeners.get(event) ?? []) cb(value as never);
  }

  connect() {
    return Promise.resolve(true);
  }

  disconnect() {
    this.disconnected = true;
  }

  pause() {
    this.paused++;
    return Promise.resolve();
  }

  togglePlay() {
    this.toggled++;
    return Promise.resolve();
  }

  seek(ms: number) {
    this.seeks.push(ms);
    return Promise.resolve();
  }

  getCurrentState() {
    return Promise.resolve(this.state);
  }

  activateElement() {
    return Promise.resolve();
  }
}

const track = (overrides: Partial<SdkTrack> = {}): SdkTrack => ({
  id: "id-1",
  uri: "spotify:track:id-1",
  type: "track",
  name: "Song",
  artists: [{ name: "Artist" }],
  album: { name: "Album", images: [{ url: "https://images.example/cover" }] },
  ...overrides,
});

const state = (overrides: Partial<SdkState> = {}): SdkState => ({
  paused: false,
  position: 1000,
  duration: 2000,
  track_window: { current_track: track(), previous_tracks: [] },
  ...overrides,
});

let fetchMock: ReturnType<typeof spyOn> | undefined;
let tokenRequests = 0;
let searchRequests = 0;
let searchUrl: URL | undefined;
let playRequests: { url: string; init?: RequestInit }[] = [];
let lost: ReturnType<typeof mock>;
let failed: ReturnType<typeof mock>;
let states: SdkState[];

function installFetch(search: unknown = { tracks: { items: [track()] } }) {
  fetchMock = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/spotify/token") {
      tokenRequests++;
      return Response.json({ token: "access-token", expiresAt: Math.floor(Date.now() / 1000) + 3600 });
    }
    if (url === "/api/image/art") {
      return Response.json({ image: "b".repeat(32) });
    }
    if (url.startsWith("https://api.spotify.com/v1/search")) {
      searchRequests++;
      searchUrl = new URL(url);
      return Response.json(search);
    }
    if (url.startsWith("https://api.spotify.com/v1/me/player/play")) {
      playRequests.push({ url, init });
      return Response.json({});
    }
    return new Response("unexpected", { status: 500 });
  }) as never);
}

function open() {
  return openSpotify({
    owner: "1",
    current: () => true,
    state: (s) => states.push(s),
    lost,
    failed,
  });
}

beforeEach(() => {
  resetSpotifyToken();
  FakePlayer.last = undefined;
  tokenRequests = 0;
  searchRequests = 0;
  searchUrl = undefined;
  playRequests = [];
  states = [];
  lost = mock();
  failed = mock();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { Spotify: { Player: FakePlayer } },
  });
});

afterEach(() => {
  fetchMock?.mockRestore();
  fetchMock = undefined;
  resetSpotifyToken();
});

test("isTrack matches the started URI and regional linked copies", () => {
  const t = track();
  expect(isTrack(t, t.uri)).toBe(true);
  expect(isTrack({ ...t, uri: "spotify:track:regional", linked_from: { uri: t.uri } }, t.uri)).toBe(true);
  expect(isTrack(null, t.uri)).toBe(false);
  expect(isTrack(t, "spotify:track:other")).toBe(false);
  expect(isTrack(t, "")).toBe(false);
});

test("artId turns a remote cover into a stored image and tolerates failures", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ image: "c".repeat(32) }));
  expect(await artId("https://images.example/cover")).toBe("c".repeat(32));
  const [, init] = fetchMock.mock.calls[0]!;
  expect(init?.method).toBe("POST");
  expect(JSON.parse(String(init?.body))).toEqual({ url: "https://images.example/cover" });

  fetchMock.mockRestore();
  fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(new Response("nope", { status: 500 }));
  expect(await artId("https://images.example/cover")).toBeNull();
});

test("openSpotify returns null when the account cannot get a player token", async () => {
  fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(new Response("no", { status: 403 }));
  expect(await open()).toBeNull();
  expect(FakePlayer.last).toBeUndefined();
});

test("opens a Spotify player and exposes search, playback and state", async () => {
  installFetch({ tracks: { items: [track({ artists: [{ name: 'The "Artist"' }] })] } });
  const out = await open();
  expect(out).not.toBeNull();
  const options = FakePlayer.last?.options as { name: string; volume?: number; getOAuthToken?: unknown } | undefined;
  expect(options?.name).toBe("Sonosphere");
  expect(options?.volume).toBe(0.8);
  expect(typeof options?.getOAuthToken).toBe("function");
  expect(tokenRequests).toBe(1);

  const found = await out!.find('The "Artist"', 'A "Song"');
  expect(found).toEqual({ uri: "spotify:track:id-1", id: "id-1", art: "b".repeat(32) });
  expect(searchRequests).toBe(1);
  expect(searchUrl?.searchParams.get("q")).toBe('track:"A Song" artist:"The Artist"');

  expect(await out!.play("spotify:track:id-1", -5)).toBe(true);
  expect(playRequests[0]?.url).toContain("device_id=device-1");
  expect(JSON.parse(String(playRequests[0]?.init?.body))).toEqual({ uris: ["spotify:track:id-1"], position_ms: 0 });
  expect((playRequests[0]?.init?.headers as Record<string, string>).Authorization).toBe("Bearer access-token");

  out!.pause();
  out!.toggle();
  out!.seek(-20);
  await Promise.resolve();
  expect(FakePlayer.last?.paused).toBe(1);
  expect(FakePlayer.last?.toggled).toBe(1);
  expect(FakePlayer.last?.seeks).toEqual([0]);

  FakePlayer.last!.state = state();
  expect(await out!.state()).toEqual(state());

  FakePlayer.last!.emit("player_state_changed", state());
  expect(states).toHaveLength(1);

  FakePlayer.last!.emit("playback_error", { message: "failed" });
  expect(failed).toHaveBeenCalledTimes(1);
  FakePlayer.last!.emit("account_error", { message: "no premium" });
  expect(lost).toHaveBeenCalledTimes(1);

  out!.close();
  expect(FakePlayer.last?.disconnected).toBe(true);
});

test("search keeps only tracks by the wanted artist and falls back to the first one", async () => {
  installFetch({
    tracks: {
      items: [
        track({ id: "wrong", uri: "spotify:track:wrong", name: "Song", artists: [{ name: "Nobody" }] }),
        track({ id: "right", uri: "spotify:track:right", name: "Different title", artists: [{ name: "Artist" }] }),
      ],
    },
  });
  const out = await open();
  expect((await out!.find("Artist", "Song"))?.id).toBe("right");

  fetchMock!.mockRestore();
  installFetch({ tracks: { items: [track({ artists: [{ name: "Nobody" }] })] } });
  resetSpotifyToken();
  const second = await open();
  expect(await second!.find("Artist", "Song")).toBeNull();
});

test("playback is refused before the player device is ready", async () => {
  installFetch();
  const out = await open();
  FakePlayer.last!.emit("not_ready", { device_id: "device-1" });
  expect(await out!.play("spotify:track:id-1")).toBe(false);
  expect(playRequests).toHaveLength(0);
});

test("a failed connection or a changed viewer yields no player", async () => {
  installFetch();
  const connect = spyOn(FakePlayer.prototype, "connect").mockResolvedValue(false);
  expect(await open()).toBeNull();
  expect(FakePlayer.last?.disconnected).toBe(true);
  connect.mockRestore();

  resetSpotifyToken();
  const current = mock(() => false);
  expect(await openSpotify({ owner: "1", current, state: () => {}, lost, failed })).toBeNull();
});

test("resetSpotifyToken forces the next player to fetch a fresh token", async () => {
  installFetch();
  const first = await open();
  expect(first).not.toBeNull();
  first!.close();
  resetSpotifyToken();
  const second = await open();
  expect(second).not.toBeNull();
  expect(tokenRequests).toBe(2);
});

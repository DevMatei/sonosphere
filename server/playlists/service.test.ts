import { beforeEach, expect, mock, test } from "bun:test";
import type { TemplateId } from "../../shared/playlists";
import type { Playlist } from "./repo";

const T = 1_700_000_000;
const DAY = 86_400;

const state = {
  top: [] as { id: number }[],
  only: [] as number[],
  loved: [] as { id: number }[],
  names: null as { artist: string; track: string } | null,
  own: null as Playlist | null,
  resolved: 900,
  appended: [] as { playlistId: number; trackId: number }[],
  calls: [] as string[],
};

mock.module("../util", () => ({ now: () => T }));
mock.module("../http", () => ({
  bad: (key: string) => {
    throw new Error(key);
  },
  missing: (key: string) => {
    throw new Error(key);
  },
}));
mock.module("../catalog/service", () => ({
  requireItem: async (type: string, id: unknown) => {
    state.calls.push(`item:${type}:${String(id)}`);
    return { type, row: { id: Number(id) } };
  },
}));
mock.module("../catalog/repo", () => ({
  withArtistEvidence: async (run: (evidence: string) => Promise<unknown>) => {
    state.calls.push("evidence");
    return run("artist-evidence");
  },
  resolveTrackTx: async (_tx: unknown, names: unknown, evidence: unknown) => {
    state.calls.push(`resolve:${JSON.stringify(names)}:${String(evidence)}`);
    return { trackId: state.resolved };
  },
}));
mock.module("../listening/repo", () => ({
  topTracks: async (scope: { userId: number; from?: number; to?: number }, limit: number) => {
    state.calls.push(`top:${scope.userId}:${scope.from ?? "-"}:${scope.to ?? "-"}:${limit}`);
    return { items: state.top, total: state.top.length };
  },
  tracksOnlyPlayed: async (userId: number, side: string, since: number, limit: number) => {
    state.calls.push(`only:${userId}:${side}:${since}:${limit}`);
    return state.only;
  },
}));
mock.module("../listening/service", () => ({
  names: async (body: Record<string, unknown>) => {
    state.calls.push(`names:${String(body.artist ?? "")}:${String(body.track ?? "")}`);
    return state.names;
  },
}));
mock.module("../users/repo", () => ({
  lovedTracksOf: async (userId: number, viewerId: number | undefined, limit: number, offset: number) => {
    state.calls.push(`loved:${userId}:${String(viewerId)}:${limit}:${offset}`);
    return state.loved;
  },
}));
mock.module("./repo", () => ({
  findOwnPlaylist: async (id: number, userId: number) => {
    state.calls.push(`find:${id}:${userId}`);
    return state.own;
  },
  appendTrack: async (playlistId: number, resolve: (tx: unknown) => Promise<number>) => {
    state.calls.push(`append:${playlistId}`);
    state.appended.push({ playlistId, trackId: await resolve({}) });
  },
}));

const service = await import("./service");

beforeEach(() => {
  state.top = [];
  state.only = [];
  state.loved = [];
  state.names = null;
  state.own = null;
  state.resolved = 900;
  state.appended = [];
  state.calls = [];
});

const templates: { template: TemplateId; call: string; source: "top" | "only" | "loved" }[] = [
  { template: "repeat", call: `top:7:${T - 7 * DAY}:${T}:25`, source: "top" },
  { template: "month", call: `top:7:${T - 30 * DAY}:${T}:30`, source: "top" },
  { template: "favourites", call: "top:7:-:-:50", source: "top" },
  { template: "forgotten", call: `only:7:before:${T - 90 * DAY}:30`, source: "only" },
  { template: "fresh", call: `only:7:after:${T - 30 * DAY}:30`, source: "only" },
  { template: "yearAgo", call: `top:7:${T - 380 * DAY}:${T - 350 * DAY}:30`, source: "top" },
  { template: "loved", call: "loved:7:undefined:50:0", source: "loved" },
];

for (const { template, call, source } of templates) {
  test(`the ${template} template reads the expected listening window`, async () => {
    if (source === "only") state.only = [4, 5];
    if (source === "top") state.top = [{ id: 4 }, { id: 5 }];
    if (source === "loved") state.loved = [{ id: 4 }, { id: 5 }];

    expect(await service.templateTracks(7, template)).toEqual([4, 5]);
    expect(state.calls).toEqual([call]);
  });
}

test("appendTrack resolves a supplied track id without name lookup", async () => {
  await service.appendTrack(5, { trackId: 42 });

  expect(state.appended).toEqual([{ playlistId: 5, trackId: 42 }]);
  expect(state.calls).toEqual(["item:track:42", "append:5"]);
});

test("appendTrack resolves names with artist evidence inside the transaction", async () => {
  state.names = { artist: "Artist", track: "Song" };

  await service.appendTrack(5, { artist: "Artist", track: "Song" });

  expect(state.appended).toEqual([{ playlistId: 5, trackId: 900 }]);
  expect(state.calls).toEqual([
    "names:Artist:Song",
    "evidence",
    "append:5",
    'resolve:{"artist":"Artist","track":"Song"}:artist-evidence',
  ]);
});

test("appendTrack refuses a body with neither a track id nor usable names", async () => {
  await expect(service.appendTrack(5, {})).rejects.toThrow("artistTrackRequired");

  expect(state.calls).toEqual(["names::"]);
  expect(state.appended).toEqual([]);
});

test("requireOwn returns the owner's playlist and rejects someone else's", async () => {
  state.own = { id: 3, userId: 7, title: "Mix", description: "", createdAt: 1, trackCount: 0, copiedFromId: null };
  expect(await service.requireOwn(3, 7)).toEqual(state.own);

  state.own = null;
  await expect(service.requireOwn(3, 8)).rejects.toThrow("playlistNotFound");
  expect(state.calls).toEqual(["find:3:7", "find:3:8"]);
});

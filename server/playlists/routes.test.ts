import { beforeEach, expect, mock, test } from "bun:test";
import type { Viewer } from "../http";
import type { PlaylistTrack } from "../../shared/playlists";

const member = {
  id: 7,
  username: "member",
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;

const playlist = {
  id: 12,
  userId: 7,
  title: "Road Trip",
  description: "Songs for driving",
  createdAt: 1_700_000_000,
  trackCount: 1,
  owner: "member",
  banned: false,
  copiedFromId: null as number | null,
};

const track: PlaylistTrack = {
  entryId: 1,
  id: 90,
  title: "Song",
  duration: 200,
  artist: "Artist",
  album: "Album",
  image: null,
  loved: 0,
};

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  playlist: playlist as typeof playlist | null,
  source: playlist as typeof playlist | null,
  tracks: [] as PlaylistTrack[],
  cards: [] as { id: number; title: string }[],
  total: 0,
  templateIds: [] as number[],
  own: { id: 3 },
  moved: true,
  calls: [] as string[],
};

mock.module("../auth/session", () => ({
  viewerOf: async () => ({ user: state.user, actor: state.actor }),
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin,
}));
mock.module("../site/audit", () => ({ audit: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => true,
  hits: async () => 0,
  hitWindows: async () => 0,
  rateWindows: async () => [],
}));
mock.module("../users/service", () => ({
  requireVisibleUser: async (name: string | null, viewer: Viewer | null) => {
    state.calls.push(`visible:${name ?? ""}:${viewer?.id ?? "anon"}`);
    return { id: 7, banned: false };
  },
  hiddenFrom: (u: { banned: boolean }, viewer: Viewer | null) => {
    state.calls.push(`hidden:${u.banned}:${viewer?.id ?? "anon"}`);
    return u.banned && !viewer?.isAdmin;
  },
}));
mock.module("../metadata/wanted", () => ({
  wantCovers: (rows: unknown[]) => rows,
}));
mock.module("./repo", () => ({
  playlistsOf: async (userId: number, limit: number, offset: number, search: string) => {
    state.calls.push(`playlists:${userId}:${limit}:${offset}:${search}`);
    return { items: state.cards, total: state.total };
  },
  findPlaylist: async (id: number) => {
    state.calls.push(`find:${id}`);
    return id === playlist.id ? state.playlist : state.source;
  },
  copyPlaylist: async (id: number, userId: number, authorize: (source: typeof playlist) => Promise<void>) => {
    state.calls.push(`copy:${id}:${userId}`);
    await authorize(state.playlist ?? missing("playlistNotFound"));
    return 11;
  },
  tracksOn: async (playlistId: number, viewerId: number | undefined, limit: number, offset: number) => {
    state.calls.push(`tracks:${playlistId}:${String(viewerId)}:${limit}:${offset}`);
    return state.tracks;
  },
  createPlaylist: async (userId: number, title: string, description: string) => {
    state.calls.push(`create:${userId}:${title}:${description}`);
    return 11;
  },
  createFilledPlaylist: async (userId: number, title: string, description: string, ids: number[]) => {
    state.calls.push(`createFilled:${userId}:${title}:${description}:${ids.join(",")}`);
    return 11;
  },
  updatePlaylist: async (id: number, fields: { title?: string; description?: string }) => {
    state.calls.push(`update:${id}:${fields.title ?? ""}:${fields.description ?? ""}`);
  },
  deletePlaylist: async (id: number) => {
    state.calls.push(`delete:${id}`);
  },
  moveEntry: async (playlistId: number, entryId: number, to: number) => {
    state.calls.push(`move:${playlistId}:${entryId}:${to}`);
    return state.moved;
  },
  removeEntry: async (playlistId: number, entryId: number) => {
    state.calls.push(`remove:${playlistId}:${entryId}`);
  },
}));
mock.module("./service", () => ({
  requireOwn: async (id: number, userId: number) => {
    state.calls.push(`own:${id}:${userId}`);
    return state.own;
  },
  appendTrack: async (playlistId: number, body: Record<string, unknown>) => {
    state.calls.push(`append:${playlistId}:${String(body.trackId)}`);
  },
  templateTracks: async (userId: number, template: string) => {
    state.calls.push(`template:${userId}:${template}`);
    return state.templateIds;
  },
  trackToAdd: async (trackId: unknown) => {
    state.calls.push(`track:${String(trackId)}`);
    return Number(trackId);
  },
}));

const { router } = await import("./routes");
const { missing } = await import("../http");

function request(path: string, method = "GET", body?: Record<string, unknown>) {
  return router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
  );
}

beforeEach(() => {
  state.user = member;
  state.actor = member;
  state.playlist = playlist;
  state.source = null;
  state.tracks = [];
  state.cards = [];
  state.total = 0;
  state.templateIds = [];
  state.own = { id: 3 };
  state.moved = true;
  state.calls = [];
});

test("lists a user's playlists with paging and a search term", async () => {
  state.cards = [{ id: 12, title: "Road Trip" }];
  state.total = 1;

  const response = await request("/api/user/playlists?name=member&limit=10&page=2&q=road");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ items: state.cards, total: 1, limit: 10 });
  expect(state.calls).toEqual(["visible:member:7", "playlists:7:10:10:road"]);
});

test("serves a playlist page and marks it as the viewer's own", async () => {
  state.tracks = [track];

  const response = await request("/api/playlist/12");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    id: 12,
    title: "Road Trip",
    description: "Songs for driving",
    owner: "member",
    createdAt: 1_700_000_000,
    mine: true,
    canCopy: true,
    tracks: [track],
    total: 1,
    limit: 100,
  });
  expect(state.calls).toEqual(["find:12", "hidden:false:7", "tracks:12:7:100:0"]);
});

test("pages the playlist tracks while keeping the full count", async () => {
  state.tracks = [track];

  const response = await request("/api/playlist/12?page=3&limit=25");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    id: 12,
    title: "Road Trip",
    description: "Songs for driving",
    owner: "member",
    createdAt: 1_700_000_000,
    mine: true,
    canCopy: true,
    tracks: [track],
    total: 1,
    limit: 25,
  });
  expect(state.calls).toEqual(["find:12", "hidden:false:7", "tracks:12:7:25:50"]);
});

test("hides a banned owner's playlist from everyone else", async () => {
  state.playlist = { ...playlist, banned: true };
  const response = await request("/api/playlist/12");

  expect(response.status).toBe(404);
  expect(state.calls).toEqual(["find:12", "hidden:true:7"]);
});

test("copies a readable playlist for the effective viewer", async () => {
  state.playlist = { ...playlist, userId: 8, owner: "other" };
  state.actor = { ...member, id: 10, isAdmin: true };
  const response = await request("/api/playlist/12/copy", "POST");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: 11 });
  expect(state.calls).toEqual(["copy:12:7"]);
});

test("does not let staff make a public copy of a hidden playlist", async () => {
  state.user = state.actor = { ...member, isAdmin: true };
  state.playlist = { ...playlist, banned: true };
  expect((await request("/api/playlist/12")).status).toBe(200);
  expect((await request("/api/playlist/12/copy", "POST")).status).toBe(404);
});

test("omits attribution when the original becomes hidden", async () => {
  state.playlist = { ...playlist, copiedFromId: 8 };
  state.source = { ...playlist, id: 8, owner: "other" };
  const response = await request("/api/playlist/12");
  expect((await response.json()).copiedFrom).toEqual({ id: 8, title: "Road Trip", owner: "other" });

  state.source = { ...state.source, banned: true };
  const hidden = await request("/api/playlist/12");
  expect((await hidden.json()).copiedFrom).toBeUndefined();
});

test("rejects a playlist without a title before creating anything", async () => {
  const response = await request("/api/playlists", "POST", { description: "No title" });

  expect(response.status).toBe(400);
  expect(state.calls).toEqual([]);
});

test("creates a playlist with its first track and a trimmed description", async () => {
  const response = await request("/api/playlists", "POST", {
    title: "  Road Trip  ",
    description: "  songs for driving  ",
    trackId: 42,
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: 11 });
  expect(state.calls).toEqual(["track:42", "createFilled:7:Road Trip:songs for driving:42"]);
});

test("rejects an unknown playlist template before reading listening history", async () => {
  const response = await request("/api/playlists/template", "POST", { template: "unknown" });

  expect(response.status).toBe(400);
  expect(state.calls).toEqual([]);
});

test("refuses a template when the user has not listened enough", async () => {
  const response = await request("/api/playlists/template", "POST", { template: "repeat" });

  expect(response.status).toBe(400);
  expect(state.calls).toEqual(["template:7:repeat"]);
});

test("creates a template playlist from the selected listening window", async () => {
  state.templateIds = [90, 91];

  const response = await request("/api/playlists/template", "POST", { template: "repeat" });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: 11 });
  expect(state.calls[0]).toBe("template:7:repeat");
  expect(state.calls[1]).toStartWith("createFilled:7:");
  expect(state.calls[1]).toEndWith(":90,91");
});

test("moves an entry within the owner's playlist", async () => {
  const response = await request("/api/playlist/3/tracks/9/move", "POST", { to: 2 });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(state.calls).toEqual(["own:3:7", "move:3:9:2"]);
});

test("rejects a move target below one before touching the playlist", async () => {
  const response = await request("/api/playlist/3/tracks/9/move", "POST", { to: 0 });

  expect(response.status).toBe(400);
  expect(state.calls).toEqual(["own:3:7"]);
});

test("requires a signed-in viewer to create a playlist", async () => {
  state.user = null;
  state.actor = null;

  const response = await request("/api/playlists", "POST", { title: "Road Trip" });

  expect(response.status).toBe(401);
  expect(state.calls).toEqual([]);
});

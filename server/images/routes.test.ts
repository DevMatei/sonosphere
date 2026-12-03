import { beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import type { Viewer } from "../http";

const member = {
  id: 7,
  username: "member",
  emailVerifiedAt: 1,
  banned: false,
  suspended: false,
  role: "user",
  isAdmin: false,
} as Viewer;

const state = {
  user: member as Viewer | null,
  actor: member as Viewer | null,
  viewerCalls: 0,
  attempt: true,
  hits: 0,
  hitWindowsWait: 0,
  rateWindows: [0, 0] as number[],
  exclusiveNull: false,
  exclusiveCalls: [] as string[],
  kv: new Map<string, unknown>(),
  setJson: [] as { key: string; value: unknown; ttl: number }[],
  storeData: new Map<string, Uint8Array>(),
  storeError: null as Error | null,
  spendReadAllowed: true,
  refunds: 0,
  capsUserBytes: 100,
  convert: null as Error | null,
  converted: { width: 10, height: 20, large: new Uint8Array([1, 2]), small: new Uint8Array([3]) },
  sniff: "png" as "jpeg" | "png" | "webp" | "gif" | null,
  strip: new Uint8Array([9, 9]) as Uint8Array,
  stripError: null as Error | null,
  remote: null as { mime: string; data: Uint8Array } | null,
  remoteCalls: [] as { url: string; small?: boolean }[],
  remoteSignals: [] as AbortSignal[],
  convertCalls: [] as Uint8Array[],
  sized: (url: string, small: boolean) => {
    state.remoteCalls.push({ url, small });
    return url;
  },
  foundImage: null as unknown,
  findImageCalls: [] as string[],
  used: 0,
  saveImageResult: "saved-image",
  saveGifResult: "saved-gif",
  staged: [] as unknown[],
  committed: [] as { staged: unknown; userId: number }[],
  discarded: [] as unknown[],
  deletedImages: [] as string[],
  events: [] as string[],
  savedGifs: [] as { data: Uint8Array; userId: number }[],
  userImages: [] as { userId: number; image: string | null }[],
  userBanners: [] as { userId: number; image: string | null }[],
  remoteArt: [] as { id: string; url: string }[],
  requireItem: null as unknown,
  itemCalls: [] as unknown[],
  hasRoom: true,
  galleryList: { items: [], main: null } as unknown,
  galleryAdded: [] as unknown[],
  galleryVotes: [] as unknown[],
  galleryRemoved: [] as unknown[],
  galleryListCalls: [] as unknown[],
};

mock.module("../auth/session", () => ({
  viewerOf: async () => {
    state.viewerCalls++;
    return { user: state.user, actor: state.actor };
  },
  impersonating: (user: Viewer | null, actor: Viewer | null) => !!user && !!actor && user.id !== actor.id,
  tokenOf: () => "",
}));
mock.module("../site/roles", () => ({
  isStaff: (u: Viewer | null) => !!u && !u.banned && (u.isAdmin || u.role === "moderator"),
  isAdmin: (u: Viewer | null) => !!u && !u.banned && u.isAdmin,
  configAdminClaims: async () => new Map(),
  configAdminIds: async () => [],
  configAdmins: async () => [],
  syncAdmins: async () => {},
}));
mock.module("../site/audit", () => ({ audit: async () => {}, auditTx: async () => {} }));
mock.module("../kv", () => ({
  attempt: async () => state.attempt,
  hits: async () => state.hits,
  hitWindows: async () => state.hitWindowsWait,
  rateWindows: async () => state.rateWindows,
  getJson: async (key: string) => state.kv.get(key) ?? null,
  setJson: async (key: string, value: unknown, ttl: number) => {
    state.setJson.push({ key, value, ttl });
    state.kv.set(key, value);
  },
  exclusive: async (name: string, _ttl: number, job: () => Promise<unknown>) => {
    state.exclusiveCalls.push(name);
    if (state.exclusiveNull) return null;
    state.events.push("lock");
    return job();
  },
}));
mock.module("../storage", () => ({
  store: {
    get: async (key: string) => {
      if (state.storeError) throw state.storeError;
      return state.storeData.get(key) ?? null;
    },
    put: async () => {},
    delete: async () => {},
  },
}));
mock.module("../storage/budget", () => ({
  caps: {
    get userBytes() {
      return state.capsUserBytes;
    },
    siteBytes: null,
    dailyWrites: null,
    dailyReads: null,
  },
  takeRead: () => {
    if (!state.spendReadAllowed) return null;
    return () => {
      state.refunds++;
    };
  },
  spendRead: async () => {
    if (!state.spendReadAllowed) return null;
    return () => {
      state.refunds++;
    };
  },
}));
mock.module("./process", () => ({
  validateGif: async () => state.events.push("validate-gif"),
  convert: async (data: Uint8Array) => {
    if (state.convert) throw state.convert;
    state.events.push("convert");
    state.convertCalls.push(data);
    return state.converted;
  },
  sniff: () => state.sniff,
}));
mock.module("./metadata", () => ({
  stripGifMetadata: () => {
    if (state.stripError) throw state.stripError;
    return state.strip;
  },
}));
mock.module("./remote", () => ({
  REMOTE_TIMEOUT_MS: 10_000,
  fetchRemote: async (url: string, signal: AbortSignal) => {
    state.remoteCalls.push({ url });
    state.remoteSignals.push(signal);
    return state.remote;
  },
  sized: (url: string, small: boolean) => state.sized(url, small),
}));
mock.module("./gallery", () => ({
  offer: async (...args: unknown[]) => {
    state.galleryAdded.push(args);
    return state.hasRoom;
  },
  list: async (...args: unknown[]) => {
    state.galleryListCalls.push(args);
    return state.galleryList;
  },
  vote: async (...args: unknown[]) => {
    state.galleryVotes.push(args);
    return { kind: "artist", itemId: 3, main: "image-a" };
  },
  remove: async (...args: unknown[]) => {
    state.galleryRemoved.push(args);
    return { kind: "artist", itemId: 3, main: "image-a" };
  },
}));
mock.module("./repo", () => ({
  findImage: async (id: string) => {
    state.findImageCalls.push(id);
    return state.foundImage;
  },
  fileOf: (key: string, variant: "large" | "small") => (variant === "small" ? `${key}-s.webp` : `${key}.webp`),
  bytesBy: async () => state.used,
  imageCountBy: async () => (state.used ? 4 : 0),
  stageImage: async (image: unknown) => {
    state.events.push("stage");
    state.staged.push(image);
    return { id: "staged-image", key: "img/staged-image", size: 3, width: 10, height: 20 };
  },
  commitImage: async (staged: unknown, userId: number) => {
    state.events.push("commit");
    state.committed.push({ staged, userId });
    return state.saveImageResult;
  },
  discardImage: async (staged: unknown) => {
    state.events.push("discard");
    state.discarded.push(staged);
  },
  deleteImage: async (image: string) => {
    state.deletedImages.push(image);
  },
  saveGif: async (data: Uint8Array, userId: number) => {
    state.events.push("gif");
    state.savedGifs.push({ data, userId });
    return state.saveGifResult;
  },
  setUserImage: async (userId: number, image: string | null) => {
    state.userImages.push({ userId, image });
  },
  setUserBanner: async (userId: number, image: string | null) => {
    state.userBanners.push({ userId, image });
  },
  saveRemoteArt: async (id: string, url: string) => {
    state.remoteArt.push({ id, url });
  },
}));
mock.module("../catalog/service", () => ({
  requireItem: async (...args: unknown[]) => {
    state.itemCalls.push(args);
    if (state.requireItem instanceof Error) throw state.requireItem;
    return { type: args[0] as string, row: { id: Number(args[1]) } };
  },
}));

const { HttpError } = await import("../http");
const { picture, router } = await import("./routes");

const id = (n: number) => n.toString(16).padStart(32, "0");

function request(path: string, method = "GET", body?: Uint8Array | Record<string, unknown>, headers?: HeadersInit) {
  const isObject = body && !(body instanceof Uint8Array);
  return router.handle(
    new Request(`https://sonosphere.test${path}`, {
      method,
      headers: {
        "x-forwarded-for": "203.0.113.1",
        ...(isObject ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : isObject ? JSON.stringify(body) : (body.buffer as ArrayBuffer),
    })
  );
}

const bytes = (text: string) => new TextEncoder().encode(text);

beforeEach(() => {
  state.viewerCalls = 0;
  state.user = member;
  state.actor = member;
  state.attempt = true;
  state.hits = 0;
  state.hitWindowsWait = 0;
  state.rateWindows = [0, 0];
  state.exclusiveNull = false;
  state.exclusiveCalls = [];
  state.kv = new Map();
  state.setJson = [];
  state.storeData = new Map();
  state.storeError = null;
  state.spendReadAllowed = true;
  state.refunds = 0;
  state.capsUserBytes = 100;
  state.convert = null;
  state.converted = { width: 10, height: 20, large: new Uint8Array([1, 2]), small: new Uint8Array([3]) };
  state.sniff = "png";
  state.strip = new Uint8Array([9, 9]);
  state.stripError = null;
  state.remote = null;
  state.remoteCalls = [];
  state.remoteSignals = [];
  state.convertCalls = [];
  state.sized = (url, small) => {
    state.remoteCalls.push({ url, small });
    return url;
  };
  state.foundImage = null;
  state.findImageCalls = [];
  state.used = 0;
  state.saveImageResult = "saved-image";
  state.saveGifResult = "saved-gif";
  state.staged = [];
  state.committed = [];
  state.discarded = [];
  state.deletedImages = [];
  state.events = [];
  state.savedGifs = [];
  state.userImages = [];
  state.userBanners = [];
  state.remoteArt = [];
  state.requireItem = { type: "artist", row: { id: 3 } };
  state.itemCalls = [];
  state.hasRoom = true;
  state.galleryList = { items: [], main: null };
  state.galleryAdded = [];
  state.galleryVotes = [];
  state.galleryRemoved = [];
  state.galleryListCalls = [];
});

test("serves an inline picture with immutable cache headers and revalidates it", async () => {
  state.foundImage = { mime: "image/gif", data: new Uint8Array([1, 2, 3]) };

  const response = await request(`/api/image/${id(1)}`);

  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/gif");
  expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  const etag = response.headers.get("etag")!;
  expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1, 2, 3]);

  const revalidated = await request(`/api/image/${id(1)}`, "GET", undefined, { "If-None-Match": etag });
  expect(revalidated.status).toBe(304);
  expect(await revalidated.text()).toBe("");
});

test("rejects an invalid picture id without reading storage", async () => {
  for (const bad of ["", "not-hex", "0123456789abcdef", "0123456789abcdef0123456789abcdef0"]) {
    const response = await request(`/api/image/${bad}`);
    expect(response.status).toBe(404);
  }
  expect(state.findImageCalls).toEqual([]);
});

test("a picture request is rate limited per address", async () => {
  state.hits = 1;

  const response = await request(`/api/image/${id(2)}`, "GET", undefined, { "x-forwarded-for": "203.0.113.200" });

  expect(response.status).toBe(429);
  expect(state.findImageCalls).toEqual([]);
});

test("an unknown picture is not found", async () => {
  const response = await request(`/api/image/${id(2)}`, "GET", undefined, { "x-forwarded-for": "203.0.113.201" });

  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "Image not found" });
});

test("large stored pictures are cached instead of read from the object store again", async () => {
  state.foundImage = { key: "img/large" };
  state.storeData.set("img/large.webp", new Uint8Array(200_000).fill(1));

  const first = await request(`/api/image/${id(9)}`, "GET", undefined, { "x-forwarded-for": "203.0.113.209" });
  const second = await request(`/api/image/${id(9)}`, "GET", undefined, {
    "x-forwarded-for": "203.0.113.210",
    cookie: "spin_session=test-session",
  });

  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  expect(second.headers.get("etag")).toBe(first.headers.get("etag"));
  expect(state.viewerCalls).toBe(0);
  expect(state.findImageCalls).toEqual([id(9)]);
});

test("a cold matching variant validator returns 304 without spending a storage read", async () => {
  state.foundImage = { key: "img/conditional", largeEtag: '"large"', smallEtag: '"small"' };
  state.spendReadAllowed = false;
  const response = await request(`/api/image/${id(114)}?s=small`, "GET", undefined, { "If-None-Match": 'W/"small"' });
  expect(response.status).toBe(304);
  expect(response.headers.get("etag")).toBe('"small"');
  expect(await response.text()).toBe("");
  expect(state.findImageCalls).toEqual([id(114)]);
});

test("stored pictures use their large or small object key", async () => {
  state.foundImage = { key: "img/key" };
  state.storeData.set("img/key.webp", bytes("large"));
  state.storeData.set("img/key-s.webp", bytes("small"));

  const large = await request(`/api/image/${id(3)}`, "GET", undefined, { "x-forwarded-for": "203.0.113.202" });
  expect(new TextDecoder().decode(await large.arrayBuffer())).toBe("large");

  const small = await request(`/api/image/${id(3)}?s=small`, "GET", undefined, {
    "x-forwarded-for": "203.0.113.203",
  });
  expect(new TextDecoder().decode(await small.arrayBuffer())).toBe("small");
});

test("remote pictures request the sized and original addresses together", async () => {
  const url = "https://i.scdn.co/image/abcdef";
  state.foundImage = { url };
  state.remote = { mime: "image/png", data: bytes("remote") };
  state.sized = (at, small) => {
    state.remoteCalls.push({ url: at, small });
    return `${at}/${small ? "small" : "large"}`;
  };

  const large = await request(`/api/image/${id(4)}`, "GET", undefined, { "x-forwarded-for": "203.0.113.204" });
  expect(new TextDecoder().decode(await large.arrayBuffer())).toBe("remote");
  expect(state.remoteCalls).toEqual([{ url, small: false }, { url: `${url}/large` }, { url }]);
  expect(state.remoteSignals[0]).toBeInstanceOf(AbortSignal);
  expect(state.remoteSignals[0]).toBe(state.remoteSignals[1]);

  const small = await request(`/api/image/${id(4)}?s=small`, "GET", undefined, {
    "x-forwarded-for": "203.0.113.205",
  });
  expect(small.status).toBe(200);
  expect(state.remoteCalls.slice(3)).toEqual([{ url, small: true }, { url: `${url}/small` }, { url }]);
});

test("player artwork saved in KV is fetched through our own address", async () => {
  state.kv.set(`art:${id(5)}`, "https://i.scdn.co/image/abcdef");
  state.remote = { mime: "image/jpeg", data: bytes("art") };

  const response = await request(`/api/image/${id(5)}`, "GET", undefined, { "x-forwarded-for": "203.0.113.206" });

  expect(response.status).toBe(200);
  expect(state.findImageCalls).toEqual([id(5)]);
  expect(state.remoteCalls).toContainEqual({ url: "https://i.scdn.co/image/abcdef", small: false });
});

test("a refundable storage read is refunded when the object store fails", async () => {
  state.foundImage = { key: "img/key" };
  state.storeError = new Error("storage down");

  await expect(picture(id(6), false)).rejects.toThrow("storage down");
  expect(state.refunds).toBe(1);
});

test("a denied storage read budget reports pictures unavailable", async () => {
  state.foundImage = { key: "img/key" };
  state.spendReadAllowed = false;

  const response = await request(`/api/image/${id(7)}`, "GET", undefined, { "x-forwarded-for": "203.0.113.207" });

  expect(response.status).toBe(503);
  expect(state.storeData.size).toBe(0);
});

test("saving Spotify artwork stores only the address and returns its hash", async () => {
  const url = "https://i.scdn.co/image/0123456789abcdef0123456789abcdef01234567";
  const response = await request("/api/image/art", "POST", { url });

  expect(response.status).toBe(200);
  const body = (await response.json()) as { image: string };
  expect(body.image).toMatch(/^[0-9a-f]{32}$/);
  expect(state.remoteArt).toEqual([{ id: body.image, url }]);
  expect(state.setJson).toEqual([{ key: `art:${body.image}`, value: url, ttl: 90 * 86_400_000 }]);
});

test("Spotify artwork rejects anonymous, foreign and rate-limited requests", async () => {
  const url = "https://i.scdn.co/image/0123456789abcdef0123456789abcdef01234567";
  state.user = null;
  expect((await request("/api/image/art", "POST", { url })).status).toBe(401);

  state.user = member;
  expect((await request("/api/image/art", "POST", { url: "https://example.com/a.jpg" })).status).toBe(400);
  expect(state.remoteArt).toEqual([]);

  state.attempt = false;
  expect((await request("/api/image/art", "POST", { url })).status).toBe(429);
  expect(state.remoteArt).toEqual([]);
});

test("uploading a profile picture converts and saves it once", async () => {
  const response = await request("/api/image?type=user", "POST", bytes("picture"));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ image: "saved-image" });
  expect(state.committed).toEqual([
    { staged: { id: "staged-image", key: "img/staged-image", size: 3, width: 10, height: 20 }, userId: 7 },
  ]);
  expect(state.staged).toEqual([state.converted]);
  expect(new TextDecoder().decode(state.convertCalls[0])).toBe("picture");
  expect(state.userImages).toEqual([{ userId: 7, image: "saved-image" }]);
  expect(state.exclusiveCalls).toEqual(["upload-lock:7"]);
});

test("body transfer, conversion and object uploads run outside the per-user lock", async () => {
  await request("/api/image?type=user", "POST", bytes("picture"));

  expect(state.events).toEqual(["convert", "stage", "lock", "commit"]);
});

test("banner uploads save the banner rather than the profile picture", async () => {
  const response = await request("/api/image?type=banner", "POST", bytes("picture"));

  expect(response.status).toBe(200);
  expect(state.userBanners).toEqual([{ userId: 7, image: "saved-image" }]);
  expect(state.userImages).toEqual([]);
});

test("about pictures are saved without changing a user picture", async () => {
  const response = await request("/api/image?type=about", "POST", bytes("picture"));

  expect(response.status).toBe(200);
  expect(state.committed).toHaveLength(1);
  expect(state.userImages).toEqual([]);
  expect(state.userBanners).toEqual([]);
});

test("changelog pictures are restricted to admins", async () => {
  const denied = await request("/api/image?type=changelog", "POST", bytes("picture"));
  expect(denied.status).toBe(403);
  expect(state.committed).toEqual([]);

  state.user = { ...member, isAdmin: true, role: "admin" } as Viewer;
  const allowed = await request("/api/image?type=changelog", "POST", bytes("picture"));
  expect(allowed.status).toBe(200);
  expect(state.committed).toHaveLength(1);
});

test("uploading requires a confirmed, unsuspended account", async () => {
  state.user = { ...member, emailVerifiedAt: null } as Viewer;
  expect((await request("/api/image?type=user", "POST", bytes("picture"))).status).toBe(403);

  state.user = { ...member, suspended: true } as Viewer;
  expect((await request("/api/image?type=user", "POST", bytes("picture"))).status).toBe(403);

  state.user = null;
  expect((await request("/api/image?type=user", "POST", bytes("picture"))).status).toBe(401);
  expect(state.committed).toEqual([]);
});

test("an empty or oversized upload is refused before conversion", async () => {
  const empty = await request("/api/image?type=user", "POST", new Uint8Array());
  expect(empty.status).toBe(400);

  const oversized = await request("/api/image?type=user", "POST", bytes("x"), {
    "content-length": "8000001",
  });
  expect(oversized.status).toBe(400);
  expect(state.committed).toEqual([]);
});

test("a role can raise the file size cap without raising the storage quota", async () => {
  state.user = {
    ...member,
    access: {
      owner: false,
      roles: [],
      permissions: ["images.upload", "images.largerUpload"],
      limits: { imageUploadMb: 12 },
    },
  };
  const withinLimit = await request("/api/image?type=user", "POST", bytes("picture"), {
    "content-length": "10000000",
  });
  expect(withinLimit.status).toBe(200);

  const overLimit = await request("/api/image?type=user", "POST", bytes("picture"), {
    "content-length": "12000001",
  });
  expect(overLimit.status).toBe(400);
  expect(await overLimit.json()).toEqual({ error: "This image exceeds your 12 MB upload limit." });

  state.used = 100;
  const full = await request("/api/image?type=user", "POST", bytes("picture"));
  expect(full.status).toBe(403);
});

test("the per-user quota is checked before reading and after conversion", async () => {
  state.used = 100;
  const full = await request("/api/image?type=user", "POST", bytes("picture"));
  expect(full.status).toBe(403);
  expect(await full.json()).toEqual({
    error: "Picture storage is full: 100 bytes used of 100 bytes. Space left: 0 bytes. Pictures stored: 4.",
  });
  expect(state.committed).toEqual([]);

  state.used = 0;
  state.converted = { width: 1, height: 1, large: new Uint8Array(60), small: new Uint8Array(60) };
  const oversized = await request("/api/image?type=user", "POST", bytes("picture"));
  expect(oversized.status).toBe(403);
  expect(await oversized.json()).toEqual({
    error:
      "This picture needs 120 bytes after processing, but you have 100 bytes left. Storage used: 0 bytes of 100 bytes. Pictures stored: 0.",
  });
  expect(state.committed).toEqual([]);
});

test("upload limits run before the conversion lock", async () => {
  state.rateWindows = [0, 1];
  const response = await request("/api/image?type=user", "POST", bytes("picture"));
  expect(response.status).toBe(429);
  expect(state.exclusiveCalls).toEqual([]);

  state.rateWindows = [0, 0];
  state.exclusiveNull = true;
  const busy = await request("/api/image?type=user", "POST", bytes("picture"));
  expect(busy.status).toBe(429);
  expect(state.committed).toEqual([]);
  expect(state.discarded).toHaveLength(1);
});

test.each(["user", "about"])("%s GIF uploads keep their animation but lose metadata", async (type) => {
  state.sniff = "gif";
  state.strip = new Uint8Array([1, 2, 3]);

  const response = await request(`/api/image?type=${type}`, "POST", bytes("GIF89a"));

  expect(response.status).toBe(200);
  expect(state.savedGifs).toEqual([{ data: new Uint8Array([1, 2, 3]), userId: 7 }]);
  expect(state.userImages).toEqual(type === "user" ? [{ userId: 7, image: "saved-gif" }] : []);
  expect(state.convertCalls).toEqual([]);
  expect(state.events).toContain("validate-gif");
});

test("an unreadable GIF and an oversized stripped GIF are refused", async () => {
  state.sniff = "gif";
  state.stripError = new Error("bad gif");
  expect((await request("/api/image?type=user", "POST", bytes("GIF89a"))).status).toBe(400);

  state.stripError = null;
  state.strip = new Uint8Array(101);
  expect((await request("/api/image?type=user", "POST", bytes("GIF89a"))).status).toBe(403);
  expect(state.savedGifs).toEqual([]);
});

test("artist and album pictures go through the gallery", async () => {
  const response = await request("/api/image?type=artist&id=3", "POST", bytes("picture"));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ image: "saved-image" });
  expect(state.itemCalls).toEqual([["artist", "3", ["artist", "album"]]]);
  expect(state.galleryAdded).toEqual([["artist", 3, "saved-image", 7]]);
});

test("a full gallery refuses the upload and removes the saved picture", async () => {
  state.hasRoom = false;
  expect((await request("/api/image?type=album&id=4", "POST", bytes("picture"))).status).toBe(403);
  expect(state.committed).toHaveLength(1);
  expect(state.deletedImages).toEqual(["saved-image"]);

  state.requireItem = new HttpError(404, "itemNotFound");
  expect((await request("/api/image?type=artist&id=3", "POST", bytes("picture"))).status).toBe(404);
  expect(state.committed).toHaveLength(1);
});

test("the gallery list requires an item and returns its pictures", async () => {
  state.galleryList = { items: [{ id: 1 }], main: "image-a" };

  const response = await request("/api/gallery?type=artist&id=3");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(state.galleryList);
  expect(state.itemCalls).toEqual([["artist", "3", ["artist", "album"]]]);
  expect(state.galleryListCalls).toEqual([["artist", 3, undefined, 7]]);
});

test("an anonymous gallery list has no viewer vote", async () => {
  state.user = null;
  state.actor = null;

  const response = await request("/api/gallery?type=album&id=4");

  expect(response.status).toBe(200);
  expect(state.galleryListCalls).toEqual([["album", 4, undefined, null]]);
});

test("voting accepts only real entries and values", async () => {
  expect((await request("/api/gallery/vote", "POST", { entryId: 1, value: 1 })).status).toBe(200);
  expect(state.galleryVotes).toEqual([[7, 1, 1]]);
  expect(state.galleryListCalls).toEqual([["artist", 3, "image-a", 7]]);

  for (const body of [
    { entryId: 0, value: 1 },
    { entryId: "one", value: 1 },
    { entryId: 1, value: 2 },
    { entryId: 1 },
  ]) {
    expect((await request("/api/gallery/vote", "POST", body)).status).toBe(400);
  }
  expect(state.galleryVotes).toHaveLength(1);
});

test("voting requires a signed-in member and respects its limit", async () => {
  state.user = null;
  expect((await request("/api/gallery/vote", "POST", { entryId: 1, value: 1 })).status).toBe(401);

  state.user = member;
  state.attempt = false;
  expect((await request("/api/gallery/vote", "POST", { entryId: 1, value: 1 })).status).toBe(429);
  expect(state.galleryVotes).toEqual([]);
});

test("deleting a gallery entry checks the id and returns the updated list", async () => {
  expect((await request("/api/gallery/not-a-number", "DELETE")).status).toBe(404);
  expect(state.galleryRemoved).toEqual([]);

  const response = await request("/api/gallery/9", "DELETE");
  expect(response.status).toBe(200);
  expect(state.galleryRemoved).toEqual([[member, member, 9]]);
  expect(state.galleryListCalls).toEqual([["artist", 3, "image-a", 7]]);
});

test("deleting a gallery entry requires a signed-in member", async () => {
  state.user = null;
  expect((await request("/api/gallery/9", "DELETE")).status).toBe(401);
  expect(state.galleryRemoved).toEqual([]);
});

test("clearing a user picture or banner requires a session and a known type", async () => {
  expect((await request("/api/image", "DELETE")).status).toBe(200);
  expect(state.userImages).toEqual([{ userId: 7, image: null }]);

  expect((await request("/api/image?type=banner", "DELETE")).status).toBe(200);
  expect(state.userBanners).toEqual([{ userId: 7, image: null }]);

  expect((await request("/api/image?type=other", "DELETE")).status).toBe(400);

  state.user = null;
  expect((await request("/api/image", "DELETE")).status).toBe(401);
});

test("a failed remote picture is not fetched again while its negative result lasts", async () => {
  try {
    state.foundImage = { url: "https://i.scdn.co/image/broken" };
    state.remote = null;

    const first = await request(`/api/image/${id(10)}`, "GET", undefined, { "x-forwarded-for": "203.0.113.210" });
    expect(first.status).toBe(404);
    const calls = state.remoteCalls.length;
    expect(calls).toBeGreaterThan(0);

    const second = await request(`/api/image/${id(10)}`, "GET", undefined, { "x-forwarded-for": "203.0.113.210" });
    expect(second.status).toBe(404);
    expect(state.remoteCalls).toHaveLength(calls);

    setSystemTime(new Date(Date.now() + 11 * 60_000));
    state.remote = { mime: "image/png", data: bytes("recovered") };
    const third = await request(`/api/image/${id(10)}`, "GET", undefined, { "x-forwarded-for": "203.0.113.210" });
    expect(third.status).toBe(200);
    expect(state.remoteCalls.length).toBeGreaterThan(calls);
  } finally {
    setSystemTime();
  }
});

test("a picture request for an oversized remote picture has no body", async () => {
  state.foundImage = { url: "https://i.scdn.co/image/abcdef" };
  state.remote = null;

  const response = await request(`/api/image/${id(8)}`, "GET", undefined, { "x-forwarded-for": "203.0.113.208" });

  expect(response.status).toBe(404);
});

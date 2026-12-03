import { requireItem } from "../catalog/service";
import { contentEtag, notModified, revalidate } from "../etag";
import { adminOnly, confirmed, need, poster } from "../guards";
import { bad, fail, ipOf, limit, limitWindows, missing, readCapped, Router, type Ctx } from "../http";
import { requestLocale } from "../i18n";

import { exclusive, getJson, hits, setJson } from "../kv";
import { store } from "../storage";
import { caps, spendRead, takeRead } from "../storage/budget";
import { convert, sniff, validateGif } from "./process";
import { stripGifMetadata } from "./metadata";
import { fetchRemote, REMOTE_TIMEOUT_MS, sized, type Picture } from "./remote";
import * as gallery from "./gallery";
import * as repo from "./repo";
import type { Ok } from "../../shared/auth";
import type { GalleryList, ImageSaved } from "../../shared/images";
import { contributionLimit, CONTRIBUTION_LIMITS } from "../../shared/access";

export const router = new Router();

const IMMUTABLE = { "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" };

type Pending = { kind: "gif"; data: Uint8Array } | { kind: "image"; staged: repo.StagedImage };

async function checkPictureSpace(c: Ctx, userId: number, used: number, incoming?: number): Promise<void> {
  const limit = caps.userBytes;
  if (incoming === undefined ? used < limit : used + incoming <= limit) return;

  const locale = requestLocale(c.req);
  const size = (bytes: number) => {
    const unit = bytes >= 1_000_000 ? "megabyte" : bytes >= 1_000 ? "kilobyte" : "byte";
    const divisor = unit === "megabyte" ? 1_000_000 : unit === "kilobyte" ? 1_000 : 1;
    return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long", maximumFractionDigits: 2 }).format(
      bytes / divisor
    );
  };
  const params = {
    used: size(used),
    limit: size(limit),
    remaining: size(Math.max(0, limit - used)),
    count: await repo.imageCountBy(userId),
  };
  if (incoming === undefined) return fail(403, "pictureStorageFull", params);
  fail(403, "pictureStorageWouldExceedLimit", { ...params, incoming: size(incoming) });
}

async function storeImage(c: Ctx, userId: number, preserveGif = false): Promise<string> {
  const hourly = contributionLimit(c.user ?? {}, "imageLimit");
  const trusted = hourly > CONTRIBUTION_LIMITS.imageLimit.standard;
  await limitWindows(
    {
      kind: "sliding",
      key: `upload:${userId}`,
      max: hourly,
      seconds: 3600,
      message: "tooManyUploadsWaitWhile",
    },
    {
      kind: "sliding",
      key: `upload-ip:${ipOf(c.req)}`,
      max: trusted ? Math.max(200, hourly * 2) : 40,
      seconds: 3600,
      message: "tooManyUploadsWaitWhile",
    }
  );
  const used = await repo.bytesBy(userId);
  await checkPictureSpace(c, userId, used);
  const maxMb = contributionLimit(c.user ?? {}, "imageUploadMb");
  const data = await readCapped(c.req, maxMb * 1_000_000);
  if (!data) return bad("imageExceedsUploadLimit", { max: maxMb });
  if (!data.length) bad("emptyUpload");
  let pending: Pending;
  if (preserveGif && sniff(data) === "gif") {
    await validateGif(data);
    let stripped: Uint8Array;
    try {
      stripped = stripGifMetadata(data);
    } catch {
      return bad("gifCouldNotRead");
    }
    await checkPictureSpace(c, userId, used, stripped.length);
    pending = { kind: "gif", data: stripped };
  } else {
    const img = await convert(data);
    await checkPictureSpace(c, userId, used, img.large.length + img.small.length);
    pending = { kind: "image", staged: await repo.stageImage(img) };
  }

  try {
    // Only the quota recheck and row insert wait for the user's other upload.
    const image = await exclusive(`upload-lock:${userId}`, 60_000, async () => {
      const current = await repo.bytesBy(userId);
      const size = pending.kind === "gif" ? pending.data.length : pending.staged.size;
      await checkPictureSpace(c, userId, current, size);
      if (pending.kind === "gif") return repo.saveGif(pending.data, userId);
      return repo.commitImage(pending.staged, userId);
    });
    return image ?? fail(429, "tooManyUploadsWaitWhile");
  } catch (error) {
    if (pending.kind === "image") await repo.discardImage(pending.staged).catch(() => {});
    throw error;
  }
}

const CACHE_BYTES = 32_000_000;
const CACHE_ENTRY_BYTES = 2_000_000;
const FAILURE_MS = 10 * 60_000;
const FAILURE_LIMIT = 10_000;
type CachedPicture = Picture & { etag: string };
const cache = new Map<string, CachedPicture>();
const inFlight = new Map<string, Promise<CachedPicture | null>>();
const failures = new Map<string, number>();
let cached = 0;

function failedRecently(key: string): boolean {
  const until = failures.get(key);
  if (until === undefined) return false;
  if (until > Date.now()) return true;
  failures.delete(key);
  return false;
}

function rememberFailure(key: string): void {
  failures.delete(key);
  failures.set(key, Date.now() + FAILURE_MS);
  const oldest = failures.keys().next();
  if (failures.size > FAILURE_LIMIT && !oldest.done) failures.delete(oldest.value);
}

function remember(key: string, pic: CachedPicture): CachedPicture {
  if (pic.data.length > CACHE_ENTRY_BYTES) return pic;
  const old = cache.get(key);
  if (old) {
    cached -= old.data.length;
    cache.delete(key);
  }
  cache.set(key, pic);
  cached += pic.data.length;
  if (cached <= CACHE_BYTES) return pic;
  for (const [k, v] of cache) {
    cache.delete(k);
    cached -= v.data.length;
    if (cached <= CACHE_BYTES) break;
  }
  return pic;
}

function recall(key: string): CachedPicture | null {
  const pic = cache.get(key);
  if (!pic) return null;
  cache.delete(key);
  cache.set(key, pic);
  return pic;
}

async function stored(key: string): Promise<Picture | null> {
  const refundRead = takeRead() ?? (await spendRead());
  if (!refundRead) return fail(503, "picturesUnavailableRestToday");
  try {
    const data = await store.get(key);
    return data && { mime: "image/webp", data };
  } catch (e) {
    refundRead();
    throw e;
  }
}

const ART_LIFE = 90 * 86400_000;
const SPOTIFY_ART = /^https:\/\/i\.scdn\.co\/image\/[0-9a-f]{40}$/;
const artKey = (id: string) => `art:${id}`;

// Pictures bypass the shared request budget, so this window stops loops without touching Valkey per file.
const IMAGE_BUDGET = 1500;
const WINDOW_MS = 60_000;
type PictureWindow = { used: number; allowed: Promise<boolean> };
const windows = new Map<number, Map<string, PictureWindow>>();

async function allowPicture(ip: string): Promise<boolean> {
  const minute = Math.floor(Date.now() / WINDOW_MS);
  let bucket = windows.get(minute);
  if (!bucket) {
    for (const key of windows.keys()) if (key < minute) windows.delete(key);
    bucket = new Map();
    windows.set(minute, bucket);
  }
  let w = bucket.get(ip);
  if (!w) {
    // One shared check per address per minute; every other picture request reuses the decision.
    w = { used: 0, allowed: hits(`image-ip:${ip}`, IMAGE_BUDGET * 4, 60).then((wait) => wait === 0) };
    bucket.set(ip, w);
  }
  if (!(await w.allowed)) return false;
  if (w.used >= IMAGE_BUDGET) return false;
  w.used++;
  return true;
}

// every picture comes from this address, whatever its source, so pages never reveal where one is kept
type FoundImage = Awaited<ReturnType<typeof repo.findImage>>;

async function load(id: string, small: boolean, found?: FoundImage): Promise<Picture | null> {
  // not every picture has every size, so the address as saved is the fallback
  const remote = async (url: string) => {
    const signal = AbortSignal.timeout(REMOTE_TIMEOUT_MS);
    const get = (address: string) => fetchRemote(address, signal).catch(() => null);
    const want = sized(url, small);
    if (want === url) return get(url);
    const [preferred, original] = await Promise.all([get(want), get(url)]);
    return preferred ?? original;
  };
  const img = found === undefined ? await repo.findImage(id) : found;
  if (!img) {
    const art = await getJson<string>(artKey(id));
    return art ? remote(art) : null;
  }
  if ("data" in img) return img;
  if ("url" in img) return remote(img.url);
  return stored(repo.fileOf(img.key, small ? "small" : "large"));
}

export async function picture(id: string, small: boolean, found?: FoundImage): Promise<CachedPicture | null> {
  const key = small ? `${id}-s` : id;
  const hit = recall(key);
  if (hit) return hit;
  if (failedRecently(key)) return null;
  const running = inFlight.get(key);
  if (running) return running;
  const pending = load(id, small, found)
    .then((pic) => {
      if (!pic) {
        rememberFailure(key);
        return null;
      }
      failures.delete(key);
      return remember(key, { ...pic, etag: contentEtag(pic.data, pic.mime) });
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, pending);
  return pending;
}

router.get(
  "/api/image/:id",
  async (c) => {
    if (!(await allowPicture(ipOf(c.req)))) fail(429, "tooManyRequests");
    const id = c.params[0] ?? "";
    if (!/^[0-9a-f]{32}$/.test(id)) missing("imageNotFound");
    const small = c.q.get("s") === "small";
    const key = small ? `${id}-s` : id;
    let found: FoundImage | undefined;
    if (c.req.headers.has("If-None-Match") && !cache.has(key) && !failedRecently(key)) {
      found = await repo.findImage(id);
      if (found && "key" in found) {
        const etag = small ? found.smallEtag : found.largeEtag;
        const response = etag && notModified(c.req, etag, { "Content-Type": "image/webp", ...IMMUTABLE });
        if (response) return response;
      }
    }
    const pic = (await picture(id, small, found)) ?? missing("imageNotFound");
    return revalidate(c.req, pic.data, pic.etag, { "Content-Type": pic.mime, ...IMMUTABLE });
  },
  { sessionless: true }
);

// album art the player found on Spotify, given an address of ours like every other picture
router.post<ImageSaved>("/api/image/art", async (c) => {
  need(c);
  await limit(`art:${ipOf(c.req)}`, 300, 3600, "tooManyRequests");
  const url = String(c.body.url ?? "");
  if (!SPOTIFY_ART.test(url)) bad("unknownPicture");
  const image = new Bun.CryptoHasher("sha256").update(url).digest("hex").slice(0, 32);
  await repo.saveRemoteArt(image, url);
  await setJson(artKey(image), url, ART_LIFE);
  return { image };
});

router.post<ImageSaved>("/api/image", async (c) => {
  const u = confirmed(poster(c));
  const type = c.q.get("type");
  if (type === "about" || type === "changelog") {
    if (type === "changelog") adminOnly(c, "changelog.manage");
    return { image: await storeImage(c, u.id, type === "about") };
  }
  if (type === "user" || type === "banner") {
    const image = await storeImage(c, u.id, true);
    if (type === "banner") await repo.setUserBanner(u.id, image);
    else await repo.setUserImage(u.id, image);
    return { image };
  }
  const item = await requireItem(type, c.q.get("id"), ["artist", "album"]);
  const image = await storeImage(c, u.id);
  if (!(await gallery.offer(item.type, item.row.id, image, u.id))) {
    await repo.deleteImage(image).catch(() => {});
    fail(403, "galleryFull");
  }
  return { image };
});

router.get<GalleryList>("/api/gallery", async (c) => {
  await limit(`gallery:${ipOf(c.req)}`, 600, 60, "tooManyRequests");
  const item = await requireItem(c.q.get("type"), c.q.get("id"), ["artist", "album"]);
  return gallery.list(item.type, item.row.id, item.row.imageId, c.user?.id ?? null);
});

router.post<GalleryList>("/api/gallery/vote", async (c) => {
  const u = confirmed(poster(c));
  await limit(`gallery-vote:${u.id}`, 240, 3600, "tooManyVotes");
  const entryId = Number(c.body.entryId);
  if (!Number.isSafeInteger(entryId) || entryId <= 0) bad("imageNotFound");
  const raw = c.body.value;
  const value = raw === 1 || raw === -1 || raw === 0 ? raw : bad("invalidVote");
  const r = await gallery.vote(u.id, entryId, value);
  return gallery.list(r.kind, r.itemId, r.main, u.id);
});

router.delete<GalleryList>("/api/gallery/:id", async (c) => {
  const u = need(c);
  const entryId = Number(c.params[0]);
  if (!Number.isSafeInteger(entryId) || entryId <= 0) missing("imageNotFound");
  const r = await gallery.remove(u, c.actor ?? u, entryId);
  return gallery.list(r.kind, r.itemId, r.main, u.id);
});

router.delete<Ok>("/api/image", async (c) => {
  const u = need(c);
  const type = c.q.get("type") ?? "user";
  if (type === "banner") await repo.setUserBanner(u.id, null);
  else if (type === "user") await repo.setUserImage(u.id, null);
  else bad("typeMustUserBanner");
  return { ok: true };
});

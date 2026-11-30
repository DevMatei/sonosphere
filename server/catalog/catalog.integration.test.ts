import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { eq, inArray, sql } from "drizzle-orm";
import {
  albums,
  artists,
  catalogueMoves,
  images,
  playlistTracks,
  scrobbles,
  sessions,
  tracks,
  userAlbums,
  userTracks,
  users,
  wikis,
} from "../db/schema";
import { digest, now, rid } from "../util";

const database = process.env.CATALOG_TEST_DATABASE_URL;
const suite = database ? describe : describe.skip;

suite("catalog, image and search integration", () => {
  let client: typeof import("../db/client");
  let metadata: typeof import("../metadata/repo");
  let elastic: ReturnType<typeof Bun.serve>;
  const bulk: unknown[][] = [];
  let rejectBulk = false;
  let searchStatus = 200;
  let searchResponses: unknown[] = [];

  async function nextBulk(index: number) {
    const deadline = performance.now() + 5000;
    while (!bulk[index] && performance.now() < deadline) await Bun.sleep(25);
    return bulk[index];
  }

  beforeAll(async () => {
    const target = new URL(database!);
    if (target.protocol !== "postgres:" || target.hostname !== "127.0.0.1" || target.pathname !== "/son283_test") {
      throw new Error("CATALOG_TEST_DATABASE_URL must point to the disposable local son283_test database");
    }
    elastic = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/_index_template/sono") return Response.json({ acknowledged: true });
        if (path === "/_bulk") {
          bulk.push(
            (await req.text())
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line))
          );
          return Response.json(rejectBulk ? { errors: true, items: [{ error: "test rejection" }] } : { errors: false });
        }
        if (path === "/_msearch") return Response.json({ responses: searchResponses }, { status: searchStatus });
        return new Response(null, { status: 404 });
      },
    });
    Object.assign(process.env, {
      DATABASE_URL: database,
      MIGRATIONS: "",
      ES_URL: elastic.url.href,
      MBDB_URL: "",
      VALKEY_URL: "",
      S3_BUCKET: "",
      DATA_DIR: `data/catalog-test/${rid()}`,
      STORAGE_MAX_MB: "",
      STORAGE_USER_MB: "",
      STORAGE_DAILY_WRITES: "",
      STORAGE_DAILY_READS: "",
    });
    client = await import("../db/client");
    metadata = await import("../metadata/repo");
  }, 30_000);

  afterAll(async () => {
    await elastic?.stop(true);
    await client?.pg.end({ timeout: 1 });
  });

  const addUser = async () => {
    const name = `catalog-${rid()}`;
    const [user] = await client.db
      .insert(users)
      .values({
        username: name,
        usernameNorm: name,
        email: `${name}@example.test`,
        passwordHash: "unused",
        registeredAt: now(),
        emailVerifiedAt: now(),
      })
      .returning({ id: users.id });
    return user!.id;
  };

  test("artist lookup prefers the exact name over its correction", async () => {
    const { findArtist } = await import("./repo");
    const exact = `Exact ${rid()}`;
    const corrected = `Corrected ${rid()}`;
    const correctedId = await metadata.addArtist(corrected);
    expect((await findArtist(exact, corrected))?.id).toBe(correctedId);

    const exactId = await metadata.addArtist(exact);
    expect((await findArtist(exact.toUpperCase(), corrected))?.id).toBe(exactId);
  });

  test("only the winning append creates catalogue entries when one playlist slot remains", async () => {
    const { findArtist, resolveTrack } = await import("./repo");
    const { createPlaylist } = await import("../playlists/repo");
    const { appendTrack } = await import("../playlists/service");
    const playlistId = await createPlaylist(await addUser(), "Capacity test", "");
    const { trackId } = await resolveTrack({ artist: `Filler ${rid()}`, track: "Filler" });
    await client.db
      .insert(playlistTracks)
      .values(Array.from({ length: 999 }, (_, i) => ({ playlistId, trackId, position: i + 1, addedAt: now() })));

    const names = [`First ${rid()}`, `Second ${rid()}`];
    const results = await Promise.allSettled(names.map((artist) => appendTrack(playlistId, { artist, track: "New" })));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    for (const [index, result] of results.entries()) {
      const artist = await findArtist(names[index]!);
      if (result.status === "fulfilled") expect(artist).not.toBeNull();
      else {
        expect(result.reason).toMatchObject({ status: 400, key: "playlistFull" });
        expect(artist).toBeNull();
      }
    }
  });

  test("artist merge deduplicates plays, retains tallies and records moves for colliding entities", async () => {
    const { db } = client;
    const { merge } = await import("../admin/catalogue.repo");
    const gallery = await import("../images/gallery");
    const userId = await addUser();
    const source = await metadata.addArtist(`Source ${rid()}`);
    const target = await metadata.addArtist(`Target ${rid()}`);
    const sourceAlbum = await metadata.addAlbum(source, "Shared Album", null);
    const targetAlbum = await metadata.addAlbum(target, "Shared Album", null);
    const targetImage = rid();
    const otherImage = rid();
    await db.insert(images).values([targetImage, otherImage].map((id) => ({ id, mime: "image/png", createdAt: 1 })));
    const targetEntry = await gallery.add("album", targetAlbum, targetImage, userId, 2);
    const duplicateEntry = await gallery.add("album", sourceAlbum, targetImage, userId, 2);
    const otherEntry = await gallery.add("album", sourceAlbum, otherImage, userId, 1);
    await gallery.vote(userId, targetEntry, 1);
    await gallery.vote(userId, duplicateEntry, -1);
    await gallery.vote(userId, otherEntry, 1);
    const sourceTrack = await metadata.addTrack(source, "Shared Track", 185);
    const targetTrack = await metadata.addTrack(target, "Shared Track", 0);
    const sourceSecond = await metadata.addTrack(source, "Another Shared Track", 120);
    const targetSecond = await metadata.addTrack(target, "Another Shared Track", 112);
    const uniqueTrack = await metadata.addTrack(source, "Unique Track", 55);
    await metadata.attachTrack(sourceTrack, sourceAlbum);
    await db.insert(wikis).values(
      [
        { itemId: sourceTrack, version: 1, content: "source" },
        { itemId: targetTrack, version: 1, content: "target original" },
        { itemId: targetTrack, version: 2, content: "target current" },
        { itemId: sourceSecond, version: 1, content: "second source" },
      ].map((wiki) => ({ ...wiki, itemType: "track", createdAt: 1 }))
    );
    await db.insert(scrobbles).values([
      { userId, trackId: sourceTrack, artistId: source, albumId: sourceAlbum, playedAt: 100 },
      { userId, trackId: sourceTrack, artistId: source, albumId: sourceAlbum, playedAt: 101 },
      { userId, trackId: targetTrack, artistId: target, albumId: targetAlbum, playedAt: 100 },
    ]);

    const result = await merge("artist", source, target, { id: null, username: "Regression" }, () => ({
      action: "catalogue.merge",
    }));
    expect(result.detail).toEqual({ merged: 3, moved: 1 });
    expect(await metadata.artistRow(source)).toBeNull();
    expect(await metadata.albumRow(sourceAlbum)).toBeNull();
    expect(await metadata.albumRow(targetAlbum)).toMatchObject({ imageId: targetImage });
    const galleryItems = await gallery.list("album", targetAlbum, targetImage, userId);
    expect(galleryItems.items.map(({ id, score }) => [id, score])).toEqual([
      [targetEntry, 1],
      [otherEntry, 1],
    ]);
    expect(await metadata.trackRow(sourceTrack)).toBeNull();
    expect(await metadata.trackRow(targetTrack)).toMatchObject({ duration: 185, albumId: targetAlbum });
    expect(await metadata.trackRow(uniqueTrack)).toMatchObject({ artistId: target });
    const history = await db
      .select({ itemId: wikis.itemId, version: wikis.version, content: wikis.content })
      .from(wikis)
      .where(inArray(wikis.itemId, [sourceTrack, targetTrack, sourceSecond, targetSecond]))
      .orderBy(wikis.itemId, wikis.version);
    expect(history).toEqual([
      { itemId: targetTrack, version: 1, content: "source" },
      { itemId: targetTrack, version: 2, content: "target original" },
      { itemId: targetTrack, version: 3, content: "target current" },
      { itemId: targetSecond, version: 1, content: "second source" },
    ]);

    const plays = await db.select().from(scrobbles).where(eq(scrobbles.userId, userId)).orderBy(scrobbles.playedAt);
    expect(plays.map((play) => [play.trackId, play.artistId, play.albumId, play.playedAt])).toEqual([
      [targetTrack, target, targetAlbum, 100],
      [targetTrack, target, targetAlbum, 101],
    ]);
    const tallies = await db.select().from(userTracks).where(eq(userTracks.userId, userId));
    expect(tallies).toEqual([expect.objectContaining({ trackId: targetTrack, plays: 2 })]);
    const moves = await db
      .select()
      .from(catalogueMoves)
      .where(inArray(catalogueMoves.fromId, [source, sourceAlbum, sourceTrack]));
    expect(moves).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "artist", fromId: source, toId: target }),
        expect.objectContaining({ kind: "album", fromId: sourceAlbum, toId: targetAlbum }),
        expect.objectContaining({ kind: "track", fromId: sourceTrack, toId: targetTrack }),
      ])
    );
  });

  test("manual scrobbles only use albums that exist, and a deleted album leaves its plays", async () => {
    const { db } = client;
    const { recordScrobbles } = await import("../listening/repo");
    const { deleteAlbum } = await import("../admin/catalogue.repo");
    const userId = await addUser();
    const artist = `Manual ${rid()}`;
    const artistId = await metadata.addArtist(artist);
    const albumId = await metadata.addAlbum(artistId, "Real Album", null);
    const trackId = await metadata.addTrack(artistId, "Song", 0);
    await metadata.attachTrack(trackId, albumId);

    const [made, typed] = await recordScrobbles(
      userId,
      [
        { artist, track: "Song", album: "Made Up Comp", playedAt: 200 },
        { artist, track: "Song", album: "real album", playedAt: 201 },
      ],
      "manual"
    );
    const albumsNow = await db.select({ id: albums.id }).from(albums).where(eq(albums.artistId, artistId));
    expect(albumsNow).toEqual([{ id: albumId }]);
    const plays = await db
      .select()
      .from(scrobbles)
      .where(inArray(scrobbles.id, [made!.id!, typed!.id!]));
    expect(plays.map((play) => [play.albumId, play.sentAlbum])).toEqual([
      [albumId, "Made Up Comp"],
      [albumId, "real album"],
    ]);

    await deleteAlbum(albumId, { id: null, username: "Regression" }, (count) => {
      expect(count).toBe(2);
      return { action: "catalogue.delete" };
    });
    expect(await metadata.albumRow(albumId)).toBeNull();
    expect(await metadata.trackRow(trackId)).toMatchObject({ albumId: null });
    const kept = await db.select().from(scrobbles).where(eq(scrobbles.userId, userId));
    expect(kept.map((play) => play.albumId)).toEqual([null, null]);
    expect(await db.select().from(userAlbums).where(eq(userAlbums.userId, userId))).toEqual([]);
  });

  test("backfill skips known releases and complete tracks, and reclaims an interrupted stale claim", async () => {
    const { db } = client;
    const artist = `Backfill ${rid()}`;
    const artistId = await metadata.addArtist(artist);
    const unknown = await metadata.addAlbum(artistId, "Unknown Release", null);
    const known = await metadata.addAlbum(artistId, "Known Release", null);
    await metadata.setAlbum(known, { mbid: crypto.randomUUID() });
    const complete = await metadata.addTrack(artistId, "Complete Track", 120);
    const incomplete = await metadata.addTrack(artistId, "Incomplete Track", 0);
    await metadata.attachTrack(complete, known);
    await metadata.attachTrack(incomplete, known);

    const batch = await metadata.unlookedBatch(10_000, 10_000, 10_000);
    expect(batch).toContainEqual({ kind: "artist", id: artistId, artist: null });
    expect(batch).toContainEqual({ kind: "album", id: unknown, artist });
    expect(batch).not.toContainEqual({ kind: "album", id: known, artist });
    expect(batch).toContainEqual({ kind: "track", id: incomplete, artist });
    expect(batch).not.toContainEqual({ kind: "track", id: complete, artist });

    const due = now() - 60;
    const claims = await Promise.all([
      metadata.claim("track", incomplete, due),
      metadata.claim("track", incomplete, due),
    ]);
    expect(claims.sort()).toEqual([false, true]);
    const remaining = await metadata.unlookedBatch(0, 0, 10_000);
    expect(remaining.map(({ id }) => id)).not.toContain(incomplete);
    await db
      .update(tracks)
      .set({ metaAt: due - 1 })
      .where(eq(tracks.id, incomplete));
    expect(await metadata.claim("track", incomplete, due)).toBe(true);
    await metadata.setTrack(incomplete, { duration: 140 });
    expect(await metadata.trackRow(incomplete)).toMatchObject({ duration: 140, albumId: known });
  });

  test("uploads both WebP variants, applies user and site limits, and sweeps only unused old images", async () => {
    const { db } = client;
    const { router } = await import("../images/routes");
    const imageRepo = await import("../images/repo");
    const { caps } = await import("../storage/budget");
    const { store } = await import("../storage");
    const { convert, sniff } = await import("../images/process");
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB9sAAAAASUVORK5CYII=",
      "base64"
    );
    const userId = await addUser();
    const token = rid();
    await db.insert(sessions).values({ token: digest(token), userId, createdAt: now() });
    const upload = (body = png) =>
      router.handle(
        new Request("http://localhost/api/image?type=about", {
          method: "POST",
          headers: { cookie: `sid=${token}`, "content-type": "image/png" },
          body,
        })
      );
    expect((await upload(Buffer.from("not an image"))).status).toBe(400);

    const converted = await convert(png);
    const size = converted.large.length + converted.small.length;
    caps.userBytes = size - 1;
    expect((await upload()).status).toBe(403);
    expect(await imageRepo.bytesBy(userId)).toBe(0);

    caps.userBytes = size;
    caps.siteBytes = size - 1;
    expect((await upload()).status).toBe(503);
    expect(await imageRepo.bytesBy(userId)).toBe(0);

    caps.siteBytes = size;
    const response = await upload();
    expect(response.status).toBe(200);
    const { image } = (await response.json()) as { image: string };
    const files = (id: string) => [`img/${id}.webp`, `img/${id}-s.webp`];
    for (const key of files(image)) expect(sniff((await store.get(key))!)).toBe("webp");
    expect(await imageRepo.bytesBy(userId)).toBe(size);
    await expect(imageRepo.saveImage(converted, null)).rejects.toMatchObject({ key: "pictureUploadsPausedNow" });

    caps.siteBytes = null;
    const old = now() - 7200;
    const referenced = await imageRepo.saveImage(converted, userId, old);
    const unused = await imageRepo.saveImage(converted, userId, old);
    await db
      .update(users)
      .set({ about: `![cover](/api/image/${referenced})` })
      .where(eq(users.id, userId));
    await imageRepo.sweepUnused();

    expect(await imageRepo.findImage(image)).not.toBeNull();
    expect(await imageRepo.findImage(referenced)).not.toBeNull();
    expect(await imageRepo.findImage(unused)).toBeNull();
    for (const key of files(unused)) expect(await store.get(key)).toBeNull();
    for (const id of [image, referenced]) {
      for (const key of files(id)) await store.delete(key);
    }
    await db.delete(images).where(inArray(images.id, [image, referenced]));
    await db.execute(sql`UPDATE site_storage SET used = (SELECT COALESCE(SUM(size), 0) FROM images)`);
  });

  test("a failed second variant leaves neither an image row nor the first object", async () => {
    const { db } = client;
    const { saveImage } = await import("../images/repo");
    const { store } = await import("../storage");
    const put = store.put.bind(store);
    const keys: string[] = [];
    const failure = spyOn(store, "put").mockImplementation(async (key, data, type) => {
      keys.push(key);
      if (key.endsWith("-s.webp")) throw new Error("second variant failed");
      await put(key, data, type);
    });
    const userId = await addUser();
    const bytes = Uint8Array.of(1, 2, 3);
    try {
      await expect(saveImage({ width: 1, height: 1, large: bytes, small: bytes }, userId)).rejects.toThrow(
        "second variant failed"
      );
      expect(keys).toHaveLength(2);
      for (const key of keys) expect(await store.get(key)).toBeNull();
      expect(await db.select().from(images).where(eq(images.uploaderId, userId))).toEqual([]);
    } finally {
      failure.mockRestore();
    }
  });

  test("search falls back per index and during outages, but honors an empty successful index", async () => {
    const { router } = await import("../search/routes");
    const lookup = async (name: string) => {
      const query = new URLSearchParams({ q: name, type: "artists" });
      const response = await router.handle(new Request(`http://localhost/api/search?${query}`));
      expect(response.status).toBe(200);
      return ((await response.json()) as { artists: { id: number }[] }).artists.map((artist) => artist.id);
    };
    const artist = async () => {
      const name = `Search ${rid()}`;
      return { name, id: await metadata.addArtist(name) };
    };

    const fallback = await artist();
    searchResponses = [{ status: 404 }, { status: 200 }];
    expect(await lookup(fallback.name)).toEqual([fallback.id]);
    const indexed = await artist();
    searchResponses = [{ status: 200, hits: { hits: [{ _id: String(indexed.id), _source: {} }] } }, { status: 404 }];
    expect(await lookup(indexed.name)).toEqual([indexed.id]);
    const empty = await artist();
    searchResponses = [{ status: 200, hits: { hits: [] } }, { status: 404 }];
    expect(await lookup(empty.name)).toEqual([]);
    const outage = await artist();
    searchStatus = 503;
    expect(await lookup(outage.name)).toEqual([outage.id]);
  });

  test("notifications index inserts, renames and deletes and failed bulk items are retried", async () => {
    const { startSearchSync } = await import("../search/sync");
    const { db } = client;
    const sync = globalThis as typeof globalThis & {
      __spinSearchListen?: Promise<{ unlisten: () => Promise<void> }>;
      __spinSearchFlush?: ReturnType<typeof setInterval>;
      __spinSearchSweep?: ReturnType<typeof setInterval>;
      __spinSearchFirst?: ReturnType<typeof setTimeout>;
    };
    startSearchSync();
    try {
      await sync.__spinSearchListen;
      rejectBulk = true;
      const name = `Indexed ${rid()}`;
      const id = await metadata.addArtist(name);
      const index = { index: { _index: "ours_artists", _id: String(id) } };
      expect(await nextBulk(0)).toEqual([index, expect.objectContaining({ name, pop: 0 })]);
      rejectBulk = false;
      expect(await nextBulk(1)).toEqual([index, expect.objectContaining({ name, pop: 0 })]);

      const renamed = `${name} Renamed`;
      await db.update(artists).set({ name: renamed }).where(eq(artists.id, id));
      expect(await nextBulk(2)).toEqual([index, expect.objectContaining({ name: renamed })]);

      await db.delete(artists).where(eq(artists.id, id));
      expect(await nextBulk(3)).toEqual([{ delete: { _index: "ours_artists", _id: String(id) } }]);
    } finally {
      clearInterval(sync.__spinSearchFlush);
      clearInterval(sync.__spinSearchSweep);
      clearTimeout(sync.__spinSearchFirst);
      await (await sync.__spinSearchListen)?.unlisten();
    }
  }, 22_000);
});

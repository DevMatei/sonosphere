import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { RedisClient } from "bun";
import postgres from "postgres";
import type { Friends, Leaderboard } from "../../shared/home";
import type { UserRecent } from "../../shared/users";

const database = process.env.SONOSPHERE_PERF_DATABASE_URL;
const valkey = process.env.SONOSPHERE_PERF_VALKEY_URL;
const listeners = 40;
const followees = 32;
const history = 100_000;
const playsPerListener = 5_000;
const recentPerListener = 100;
const token = "decafbad";

type Query = { text: string; params: unknown[] };
type Plan = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Index Cond"?: string;
  Plans?: Plan[];
};
const statements: Query[] = [];
let pg: typeof import("./client").pg;
let home: typeof import("../home/routes").router;
let users: typeof import("../users/routes").router;
let mirrors: typeof import("../listenbrainz/mirrors");
let observer: postgres.Sql;
let redis: RedisClient;
let at: number;

function localUrl(value: string, protocol: string) {
  const url = new URL(value);
  if (url.hostname !== "127.0.0.1" || url.protocol !== protocol) throw new Error("Use disposable loopback services");
  return url;
}

async function seed() {
  await pg.begin(async (tx) => {
    // Bulk fixture inserts run the real scrobble triggers; keep their deadline separate from request queries.
    await tx`SET LOCAL statement_timeout = '120s'`;
    await tx`
      INSERT INTO users (id, username, username_norm, email, password_hash, registered_at, private_listening)
      SELECT i, 'perf' || i, 'perf' || i, i || '@example.invalid', 'unused', ${at - 30 * 86400}, i = ${followees + 2}
      FROM generate_series(1, ${listeners + 1}) AS i`;
    await tx`
      INSERT INTO artists (id, name, name_norm, created_at)
      SELECT i, 'Artist ' || i, 'artist ' || i, ${at} FROM generate_series(1, 100) AS i`;
    await tx`
      INSERT INTO tracks (id, artist_id, title, title_norm, duration, created_at)
      SELECT i, 1 + (i - 1) % 100, 'Track ' || i, 'track ' || i, 180, ${at} FROM generate_series(1, 500) AS i`;
    await tx`
      INSERT INTO scrobbles (user_id, track_id, artist_id, played_at)
      SELECT user_id, 1 + (i - 1) % 500, 1 + (i - 1) % 100,
        CASE WHEN i <= ${recentPerListener} THEN ${at}::int - i * 200 - user_id
             ELSE ${at}::int - 8 * 86400 - i * 240 - user_id END
      FROM generate_series(2, ${listeners + 1}) AS user_id
      CROSS JOIN LATERAL generate_series(1, CASE WHEN user_id = 2 THEN ${history}::int ELSE ${playsPerListener}::int END) AS i`;
    await tx`
      INSERT INTO follows (follower_id, followee_id, created_at)
      SELECT 1, i, ${at} FROM generate_series(2, ${followees + 2}) AS i`;
    await tx`INSERT INTO now_playing (user_id, track_id, started_at, expires_at) VALUES (2, 1, ${at}, ${at + 3600})`;
    const { digest } = await import("../util");
    await tx`INSERT INTO sessions (token, user_id, created_at, last_seen_at) VALUES (${digest(token)}, 1, ${at}, ${at})`;
  });
  await pg`ANALYZE`;
}

async function request<T>(router: typeof home, path: string, signedIn = false): Promise<T> {
  const headers = signedIn ? { cookie: `sid=${token}` } : undefined;
  const response = await router.handle(new Request(`http://localhost${path}`, { headers }));
  const data = await response.json();
  expect(response.status, JSON.stringify(data).slice(0, 300)).toBe(200);
  return data as T;
}

function report(label: string, started: number, maxMs: number, queries: Query[], maxQueries: number) {
  const elapsed = performance.now() - started;
  console.info(`${label}: ${queries.length}/${maxQueries} SQL statements, ${elapsed.toFixed(0)}/${maxMs} ms`);
  expect(queries.length, `${label} query count`).toBeLessThanOrEqual(maxQueries);
  expect(elapsed, `${label} elapsed time`).toBeLessThan(maxMs);
}

async function waitFor(predicate: () => boolean, label: string) {
  const until = performance.now() + 3_000;
  while (!predicate()) {
    if (performance.now() >= until) throw new Error(`Timed out waiting for ${label}`);
    await Bun.sleep(5);
  }
}

function nodes(plan: Plan): Plan[] {
  return [plan, ...(plan.Plans ?? []).flatMap(nodes)];
}

async function explain(query: Query) {
  const [row] = await observer.unsafe<{ "QUERY PLAN": { Plan: Plan }[] }[]>(
    `EXPLAIN (FORMAT JSON) ${query.text}`,
    query.params as postgres.ParameterOrJSON<never>[]
  );
  return nodes(row!["QUERY PLAN"][0]!.Plan);
}

const timelineQuery = (q: Query) => q.text.toLowerCase().includes('from "scrobbles"') && /order by/i.test(q.text);
const coversQuery = (q: Query) => q.text.includes('and "albums"."image_id" is null');

describe.skipIf(!database && !valkey)("database load", () => {
  beforeAll(async () => {
    if (!database || !valkey) throw new Error("Set both SONOSPHERE_PERF_DATABASE_URL and SONOSPHERE_PERF_VALKEY_URL");
    if (localUrl(database, "postgres:").pathname !== "/sonosphere_perf") {
      throw new Error("Use an empty disposable database named sonosphere_perf");
    }
    localUrl(valkey, "redis:");
    observer = postgres(database, { max: 1 });
    const tables = await observer`SELECT 1 FROM pg_tables WHERE schemaname = 'public' LIMIT 1`;
    if (tables.length) throw new Error("The performance database must be empty");
    redis = new RedisClient(valkey, { autoReconnect: false, connectionTimeout: 2_000 });
    if (Number(await redis.send("DBSIZE", []))) throw new Error("The performance Valkey database must be empty");

    process.env.DATABASE_URL = database;
    process.env.VALKEY_URL = valkey;
    process.env.DB_POOL = "8";
    process.env.MIGRATIONS = "";
    process.env.PREFLIGHT = "";
    ({ pg } = await import("./client"));
    ({ router: home } = await import("../home/routes"));
    ({ router: users } = await import("../users/routes"));
    mirrors = await import("../listenbrainz/mirrors");
    at = Math.floor(Date.now() / 1000);
    await seed();
    pg.options.debug = (_connection, text, params) => statements.push({ text, params: [...params] });
    await Promise.all(Array.from({ length: 8 }, () => pg`SELECT 1`));
  }, 240_000);

  afterAll(async () => {
    redis?.close();
    await Promise.all([pg?.end({ timeout: 2 }), observer?.end({ timeout: 2 })]);
  });

  test.each(["overall", "7day"] as const)(
    "%s leaderboard coalesces cold requests and serves warm reads",
    async (period) => {
      statements.length = 0;
      const path = `/api/leaderboard?period=${period}`;
      const start = performance.now();
      const boards = await Promise.all(Array.from({ length: 12 }, () => request<Leaderboard>(home, path)));
      const total = period === "overall" ? history + (listeners - 1) * playsPerListener : listeners * recentPerListener;
      expect(boards.map((board) => board.totals.plays)).toEqual(Array<number>(12).fill(total));
      expect(boards[0]!.plays).toHaveLength(5);
      expect(statements.length).toBeGreaterThan(0);
      // Overall devotion fetches actual play totals for the ranked listeners in one extra batch.
      report(`${period} cold fan-in`, start, 2_500, statements, period === "overall" ? 6 : 5);

      if (period === "overall") {
        expect(statements.some((q) => /from "scrobbles"/.test(q.text))).toBe(false);
      } else {
        const scans = statements.filter((q) => q.text.includes('from "scrobbles"'));
        expect(scans).toHaveLength(3);
        for (const q of scans) {
          const plan = await explain(q);
          expect(plan.some((node) => node["Relation Name"] === "scrobbles" && node["Node Type"] === "Seq Scan")).toBe(
            false
          );
          expect(
            plan.some(
              (node) =>
                (node["Index Name"] === "scrobbles_time" || node["Index Name"] === "scrobbles_user_time") &&
                node["Index Cond"]?.includes("played_at")
            )
          ).toBe(true);
        }
      }

      statements.length = 0;
      const warm = performance.now();
      expect(await request<Leaderboard>(home, path)).toEqual(boards[0]!);
      report(`${period} warm`, warm, 300, statements, 0);
    },
    15_000
  );

  test("friends feed caps fan-out and returns active, recent and visible listeners", async () => {
    statements.length = 0;
    const start = performance.now();
    const feed = await request<Friends>(home, "/api/home/friends", true);
    expect(statements.some(coversQuery)).toBe(false);
    report("friends feed", start, 1_500, statements, 6);
    expect(feed.items).toHaveLength(followees);
    expect(feed.items[0]).toMatchObject({ user: { id: 2 }, nowPlaying: true });
    expect(feed.items[1]).toMatchObject({ user: { id: 3 }, nowPlaying: false });
    expect(feed.items.some(({ user }) => user.id === followees + 2)).toBe(false);
    expect(statements.filter((q) => q.text.includes('from "now_playing"'))).toHaveLength(1);
    expect(statements.filter((q) => q.text.includes('from "user_last_scrobbles"'))).toHaveLength(1);
    expect(statements.some((q) => q.text.includes('from "scrobbles"'))).toBe(false);
  }, 8_000);

  test("large listener timeline pages and counts without scanning the play log", async () => {
    statements.length = 0;
    const start = performance.now();
    const page = await request<UserRecent>(users, "/api/user/recent?name=perf2&page=2&limit=50");
    await waitFor(() => statements.some(coversQuery), "timeline cover query");
    report("large timeline page", start, 750, statements, 5);
    expect(page.items).toHaveLength(50);
    expect(page.items[0]!.playedAt).toBe(at - 51 * 200 - 2);
    expect(page.total).toBe(history);
    const query = statements.find(timelineQuery);
    expect(query).toBeDefined();
    const plan = await explain(query!);
    expect(plan.map((node) => node["Index Name"])).toContain("scrobbles_user_time");
    expect(plan.some((node) => node["Relation Name"] === "scrobbles" && node["Node Type"] === "Seq Scan")).toBe(false);
    expect(statements.some((q) => q.text.includes('from "user_tracks"'))).toBe(true);
  }, 8_000);

  test("deep timeline cursor seeks into the index without counting the history", async () => {
    statements.length = 0;
    const boundary = 70_000;
    const played = (i: number) => at - 8 * 86400 - i * 240 - 2;
    const recent = "/api/user/recent?name=perf2&limit=2";
    const page = await request<UserRecent>(users, `${recent}&before=${played(boundary)},2147483647`);
    expect(page.items.map((row) => row.playedAt)).toEqual([played(boundary), played(boundary + 1)]);
    expect(page.total).toBeUndefined();
    expect(page.before).toBeDefined();
    const next = await request<UserRecent>(users, `${recent}&before=${page.before}`);
    expect(next.items.map((row) => row.playedAt)).toEqual([played(boundary + 2), played(boundary + 3)]);
    expect(statements.some((q) => /count\(|from "user_tracks"/.test(q.text))).toBe(false);
    const query = statements.find(timelineQuery)!;
    expect(query.text).not.toContain("offset");
    const index = (await explain(query)).find((node) => node["Index Name"] === "scrobbles_user_time");
    expect(index?.["Index Cond"]).toContain("ROW(played_at, id)");
  });

  test("relay worker batches due listens and leaves a cooling-down user's queue intact", async () => {
    const playedAt = at - 60;
    async function queue(userId: number, timestamp: number) {
      const id = await mirrors.relayMirrorStore.queue(userId, {
        type: "single",
        listens: [{ artist: "Artist 1", track: "Track 1", timestamp, mbid: null, client: "perf" }],
      });
      await mirrors.relayMirrorStore.accept(id);
      return id;
    }

    const retry = await queue(3, playedAt);
    const waiting = await queue(3, playedAt + 1);
    await pg`UPDATE relay_mirrors SET attempts = 1, next_at = ${at + 3600} WHERE id = ${retry}`;
    const first = await queue(4, playedAt);
    const second = await queue(4, playedAt + 1);
    statements.length = 0;

    await mirrors.runRelayDrain();

    const inserts = statements.filter((q) => q.text.toLowerCase().includes('insert into "scrobbles"'));
    expect(inserts).toHaveLength(1);
    expect(
      await pg`SELECT id FROM scrobbles WHERE user_id = 4 AND played_at IN (${playedAt}, ${playedAt + 1})`
    ).toHaveLength(2);
    expect(await pg`SELECT id FROM relay_mirrors WHERE id IN (${first}, ${second})`).toHaveLength(0);
    const pending = await pg<{ id: number }[]>`
      SELECT id FROM relay_mirrors WHERE id IN (${retry}, ${waiting}) ORDER BY id`;
    expect(pending.map((row) => row.id)).toEqual([retry, waiting]);

    await pg`UPDATE relay_mirrors SET next_at = ${at} WHERE id = ${retry}`;
    await mirrors.runRelayDrain();
    expect(await pg`SELECT id FROM relay_mirrors WHERE id IN (${retry}, ${waiting})`).toHaveLength(0);
  });

  test("relay worker allows one overlapping tick while a player timeline stays responsive", async () => {
    const playedAt = at - 30;
    const id = await mirrors.relayMirrorStore.queue(2, {
      type: "single",
      listens: [{ artist: "Artist 1", track: "Track 1", timestamp: playedAt, mbid: null, client: "perf" }],
    });
    await mirrors.relayMirrorStore.accept(id);
    statements.length = 0;
    let worker: ReturnType<typeof mirrors.runRelayDrain> | undefined;
    try {
      await observer.begin(async (tx) => {
        // Hold the queue row so contenders always arrive before the real worker can finish.
        await tx`SELECT id FROM relay_mirrors WHERE id = ${id} FOR UPDATE`;
        worker = mirrors.runRelayDrain();
        await waitFor(
          () => statements.some((q) => q.text.startsWith('delete from "relay_mirrors"') && q.params.length === 1),
          "worker queue acknowledgement"
        );

        const lock = await redis.get("spin:lock:relay-mirrors");
        expect(lock).toBeTruthy();
        const before = statements.length;
        const start = performance.now();
        const results = await Promise.all(Array.from({ length: 12 }, () => mirrors.runRelayDrain()));
        expect(results).toEqual(Array<null>(12).fill(null));
        report("overlapping worker contenders", start, 500, statements.slice(before), 0);

        const timeline = performance.now();
        const page = await request<UserRecent>(users, "/api/user/recent?name=perf2&limit=10");
        await waitFor(() => statements.slice(before).some(coversQuery), "overlap timeline cover query");
        report("timeline during worker overlap", timeline, 750, statements.slice(before), 6);
        expect(page.items[0]!.playedAt).toBe(playedAt);
        expect(page.total).toBe(history + 1);
      });
    } finally {
      await worker;
    }
    expect(await redis.get("spin:lock:relay-mirrors")).toBeNull();
    expect(await pg`SELECT id FROM relay_mirrors WHERE id = ${id}`).toHaveLength(0);
    expect(await pg`SELECT id FROM scrobbles WHERE user_id = 2 AND played_at = ${playedAt}`).toHaveLength(1);
  }, 10_000);
});

import postgres from "postgres";
import { buildMatrix, evaluate, rng, train } from "./als";
import { dislikeWeight } from "./dislikes";

declare const self: Worker;

const MAX_USERS = 2_000;
const MAX_ARTISTS = 50_000;
const MAX_PER_USER = 500;
const MAX_DISMISSES_PER_USER = 100;
const FACTOR_BATCH = 5_000;
// users whose held-back artist is used to grade the model
const MAX_EVAL = 1_000;
const TOP_N = 20;

export type TrainResult = {
  at: number;
  users: number;
  artists: number;
  k: number;
  hitModel: number;
  hitPopular: number;
  evalUsers: number;
  quality: number;
  ms: number;
};

async function run(url: string): Promise<TrainResult> {
  const started = Date.now();
  const db = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const rows = await db<{ u: number; artists: number[]; plays: number[] }[]>`
      WITH listeners AS MATERIALIZED (
        SELECT user_id AS id FROM user_artists
        WHERE plays > 0 GROUP BY user_id
        ORDER BY SUM(plays) DESC, user_id LIMIT ${MAX_USERS}
      ),
      library AS MATERIALIZED (
        SELECT listeners.id AS u, top.artist_id AS a, top.plays AS p
        FROM listeners
        CROSS JOIN LATERAL (
          SELECT artist_id, plays FROM user_artists
          WHERE user_id = listeners.id AND plays > 0
          ORDER BY plays DESC, artist_id LIMIT ${MAX_PER_USER}
        ) top
      ),
      shared AS (
        SELECT a FROM library GROUP BY a HAVING COUNT(*) >= 2
        ORDER BY COUNT(*) DESC, a LIMIT ${MAX_ARTISTS}
      )
      SELECT u, array_agg(a ORDER BY p DESC, a) AS artists, array_agg(p ORDER BY p DESC, a) AS plays
      FROM library JOIN shared USING (a)
      GROUP BY u HAVING COUNT(*) >= 2 ORDER BY u`;
    const userIds = rows.map((r) => r.u);
    const userOf = new Map(userIds.map((id, i) => [id, i]));
    const itemOf = new Map<number, number>();
    for (const row of rows) {
      for (const id of row.artists) {
        if (!itemOf.has(id)) itemOf.set(id, itemOf.size);
      }
    }
    const artistIds = [...itemOf.keys()];

    // dismissals of artists the user has not played, summed per artist
    const dismissed = new Map<string, { user: number; item: number; w: number }>();
    const at = Math.floor(Date.now() / 1000);
    const dislikes = db<{ u: number; a: number; kind: string; at: number }[]>`
      SELECT listener.id AS u, d.artist_id AS a, d.kind, d.created_at AS at
      FROM unnest(${userIds}::integer[]) listener(id)
      CROSS JOIN LATERAL (
        SELECT artist_id, kind, created_at FROM rec_dislikes d
        WHERE d.user_id = listener.id
          AND NOT EXISTS (
            SELECT 1 FROM user_artists ua
            WHERE ua.user_id = d.user_id AND ua.artist_id = d.artist_id AND ua.plays > 0
          )
        ORDER BY created_at DESC, kind, item_id LIMIT ${MAX_DISMISSES_PER_USER}
      ) d`.cursor(10_000);
    for await (const batch of dislikes) {
      for (const r of batch) {
        const user = userOf.get(r.u);
        const item = itemOf.get(r.a);
        if (user === undefined || item === undefined) continue;
        const key = `${user}:${item}`;
        const d = dismissed.get(key) ?? { user, item, w: 0 };
        d.w = Math.min(1, d.w + dislikeWeight(r.kind, r.at, at));
        dismissed.set(key, d);
      }
    }

    // hold back one artist from a sample of users with enough history, to grade the model on
    const rand = rng(userIds.length * 7919 + artistIds.length);
    const candidates = rows.map((row, i) => ({ row, i })).filter(({ row }) => row.artists.length >= 5);
    const keepOdds = Math.min(1, MAX_EVAL / Math.max(1, candidates.length));
    const heldBack = new Map<number, number>(); // user index -> position in their list
    for (const { row, i } of candidates) {
      if (rand() < keepOdds) heldBack.set(i, Math.floor(rand() * row.artists.length));
    }

    const n = rows.reduce((total, row) => total + row.artists.length, dismissed.size - heldBack.size);
    const eu = new Int32Array(n);
    const ei = new Int32Array(n);
    const ep = new Float32Array(n);
    const held: { user: number; item: number }[] = [];
    let e = 0;
    rows.forEach(({ artists, plays }, ui) => {
      const skip = heldBack.get(ui);
      artists.forEach((id, pos) => {
        const item = itemOf.get(id)!;
        if (pos === skip) {
          held.push({ user: ui, item });
          return;
        }
        eu[e] = ui;
        ei[e] = item;
        ep[e] = plays[pos]!;
        e++;
      });
    });
    for (const d of dismissed.values()) {
      eu[e] = d.user;
      ei[e] = d.item;
      ep[e] = -d.w;
      e++;
    }

    const k = userIds.length < 200 ? 16 : 32;
    const m = buildMatrix(userIds.length, artistIds.length, eu, ei, ep);
    const model = train(m, { k, iterations: 12, lambda: 2, alpha: 4, seed: 1 });
    const grade = evaluate(m, model, held, TOP_N);
    // trust is the edge over plain popularity, discounted while there are few users to judge by
    const edge = grade.model > 0 ? Math.max(0, (grade.model - grade.popular) / grade.model) : 0;
    const quality = grade.users < 20 ? 0 : edge * Math.min(1, grade.users / 100);
    const result: TrainResult = {
      at: Math.floor(Date.now() / 1000),
      users: userIds.length,
      artists: artistIds.length,
      k,
      hitModel: grade.model,
      hitPopular: grade.popular,
      evalUsers: grade.users,
      quality,
      ms: 0,
    };

    await db.begin(async (tx) => {
      await tx`DELETE FROM taste_factors`;
      const bytes = k * Float32Array.BYTES_PER_ELEMENT;
      for (const [kind, ids, vectors] of [
        ["user", userIds, model.x],
        ["artist", artistIds, model.y],
      ] as const) {
        for (let i = 0; i < ids.length; i += FACTOR_BATCH) {
          const batch = ids.slice(i, i + FACTOR_BATCH).map((id, j) => ({
            kind,
            id,
            vec: Buffer.from(vectors.buffer, vectors.byteOffset + (i + j) * bytes, bytes),
          }));
          await tx`INSERT INTO taste_factors ${tx(batch, "kind", "id", "vec")}`;
        }
      }
      result.ms = Date.now() - started;
      await tx`
        INSERT INTO meta (key, value) VALUES ('taste_model', ${JSON.stringify(result)})
        ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
    });
    return result;
  } finally {
    await db.end();
  }
}

self.onmessage = async (ev: MessageEvent<{ url: string }>) => {
  try {
    postMessage({ ok: true, result: await run(ev.data.url) });
  } catch (err) {
    postMessage({ ok: false, error: String(err instanceof Error ? err.stack : err) });
  }
};

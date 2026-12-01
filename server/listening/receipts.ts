import { and, eq, sql, type SQL } from "drizzle-orm";
import type { ScrobbleReceipt } from "../../shared/listening";
import { type Conn, type Tx, transactRetry } from "../db/client";
import { albums, artists, scrobbleReceipts, scrobbleReceiptRows, scrobbles, tracks } from "../db/schema";
import { fail } from "../http";

const UNDO_MS = 60_000;
const clock = sql`(extract(epoch FROM clock_timestamp()) * 1000)::bigint`;

export async function lockReceipts(tx: Tx, userId: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(727010, ${userId})`);
}

export async function startReceipt(tx: Tx, userId: number) {
  const id = crypto.randomUUID();
  await tx.insert(scrobbleReceipts).values({ id, userId, expiresAt: 0 });
  return id;
}

export async function finishReceipt(
  tx: Tx,
  id: string,
  count: number,
  removed: number
): Promise<ScrobbleReceipt | null> {
  if (!count) {
    await tx.delete(scrobbleReceipts).where(eq(scrobbleReceipts.id, id));
    return null;
  }
  const [row] = await tx
    .update(scrobbleReceipts)
    .set({ expiresAt: sql`${clock} + ${UNDO_MS}` })
    .where(eq(scrobbleReceipts.id, id))
    .returning({ expiresAt: scrobbleReceipts.expiresAt });
  return { id, expiresAt: row!.expiresAt, removed };
}

export async function captureDeleted(tx: Tx, receiptId: string, deletion: SQL): Promise<number> {
  const [row] = await tx.execute<{ count: number }>(sql`
    WITH gone AS (${deletion} RETURNING play.*), saved AS (
      INSERT INTO ${scrobbleReceiptRows} (receipt_id, scrobble_id, original)
      SELECT ${receiptId}, gone.id, to_jsonb(gone) FROM gone
      RETURNING 1
    )
    SELECT count(*)::int AS count FROM saved
  `);
  return row!.count;
}

export async function undoReceipt(userId: number, id: string): Promise<void> {
  await transactRetry(async (tx) => {
    await lockReceipts(tx, userId);
    const [receipt] = await tx
      .select({ id: scrobbleReceipts.id })
      .from(scrobbleReceipts)
      .where(and(eq(scrobbleReceipts.id, id), eq(scrobbleReceipts.userId, userId)))
      .for("update");
    if (!receipt) fail(404, "scrobbleUndoUnavailable");
    const [active] = await tx.execute(sql`
      SELECT 1 FROM ${scrobbleReceipts} WHERE id = ${id} AND expires_at > ${clock}
    `);
    if (!active) fail(404, "scrobbleUndoUnavailable");

    // The tuple version also detects edits that changed the values and then changed them back.
    const [check] = await tx.execute<{ matches: boolean }>(sql`
      WITH gone AS (
        DELETE FROM ${scrobbles} AS play USING ${scrobbleReceiptRows} AS saved
        WHERE saved.receipt_id = ${id} AND play.user_id = ${userId} AND play.id = saved.scrobble_id
          AND play.xmin::text = saved.edited_version
        RETURNING 1
      )
      SELECT (SELECT count(*) FROM gone) = count(edited_version) AS matches
      FROM ${scrobbleReceiptRows} WHERE receipt_id = ${id}
    `);
    if (!check?.matches) fail(409, "scrobbleUndoConflict");

    const [restored] = await tx.execute<{ complete: boolean }>(sql`
      WITH added AS (
        INSERT INTO ${scrobbles} (id, user_id, track_id, artist_id, album_id, played_at, source,
                                  sent_artist, sent_track, sent_album)
        SELECT play.id, play.user_id, play.track_id, play.artist_id, play.album_id, play.played_at, play.source,
               play.sent_artist, play.sent_track, play.sent_album
        FROM ${scrobbleReceiptRows} AS saved
        CROSS JOIN LATERAL jsonb_populate_record(NULL::scrobbles, saved.original) AS play
        JOIN ${tracks} AS track ON track.id = play.track_id
        JOIN ${artists} AS artist ON artist.id = play.artist_id
        WHERE saved.receipt_id = ${id} AND play.user_id = ${userId}
          AND (play.album_id IS NULL OR EXISTS (SELECT 1 FROM ${albums} AS album WHERE album.id = play.album_id))
        ON CONFLICT DO NOTHING
        RETURNING 1
      )
      SELECT (SELECT count(*) FROM added) = count(*) AS complete
      FROM ${scrobbleReceiptRows} WHERE receipt_id = ${id}
    `);
    if (!restored?.complete) fail(409, "scrobbleUndoConflict");
    await tx.delete(scrobbleReceipts).where(eq(scrobbleReceipts.id, id));
  });
}

export async function pruneScrobbleReceipts(conn: Conn) {
  await conn.execute(sql`
    DELETE FROM ${scrobbleReceipts} WHERE id IN (
      SELECT id FROM ${scrobbleReceipts} WHERE expires_at <= (extract(epoch FROM statement_timestamp()) * 1000)::bigint
      ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
    )
  `);
}

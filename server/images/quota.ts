import { eq, sql } from "drizzle-orm";
import { type Conn } from "../db/client";
import { siteStorage } from "../db/schema";
import { fail } from "../http";
import { caps } from "../storage/budget";

const SITE_SHARDS = 16;

const shardOf = (seed: string) => 1 + (Number.parseInt(seed.slice(0, 8), 16) % SITE_SHARDS);

export async function reserveSiteBytes(conn: Conn, size: number, seed: string): Promise<void> {
  const max = caps.siteBytes;
  if (max !== null) {
    const [row] = await conn.select({ used: sql<number>`COALESCE(SUM(${siteStorage.used}), 0)` }).from(siteStorage);
    if (Number(row?.used ?? 0) + size > max) fail(503, "pictureUploadsPausedNow");
  }
  await conn
    .insert(siteStorage)
    .values({ id: shardOf(seed), used: size })
    .onConflictDoUpdate({ target: siteStorage.id, set: { used: sql`${siteStorage.used} + ${size}` } });
}

export async function releaseSiteBytes(conn: Conn, size: number, seed: string): Promise<void> {
  await conn
    .update(siteStorage)
    .set({ used: sql`${siteStorage.used} - ${size}` })
    .where(eq(siteStorage.id, shardOf(seed)));
}

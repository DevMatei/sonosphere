import { and, eq, sql } from "drizzle-orm";
import { type Conn } from "../db/client";
import { siteStorage } from "../db/schema";
import { fail } from "../http";
import { caps } from "../storage/budget";

const SITE_ROW = 1;

export async function reserveSiteBytes(conn: Conn, size: number): Promise<void> {
  const max = caps.siteBytes;
  const [row] = await conn
    .update(siteStorage)
    .set({ used: sql`${siteStorage.used} + ${size}` })
    .where(
      max === null
        ? eq(siteStorage.id, SITE_ROW)
        : and(eq(siteStorage.id, SITE_ROW), sql`${siteStorage.used} + ${size} <= ${max}`)
    )
    .returning({ id: siteStorage.id });
  if (!row) fail(503, "pictureUploadsPausedNow");
}

export async function releaseSiteBytes(conn: Conn, size: number): Promise<void> {
  await conn
    .update(siteStorage)
    .set({ used: sql`${siteStorage.used} - ${size}` })
    .where(eq(siteStorage.id, SITE_ROW));
}

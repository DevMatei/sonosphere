import { eq } from "drizzle-orm";
import { db } from "../db/client";
import { nowPlaying } from "../db/schema";
import { now } from "../util";

/** When the viewer's current play stops being current, or null when nothing is playing. */
export async function nowPlayingExpiry(userId: number): Promise<number | null> {
  const [row] = await db
    .select({ expiresAt: nowPlaying.expiresAt })
    .from(nowPlaying)
    .where(eq(nowPlaying.userId, userId));
  return row && row.expiresAt > now() ? row.expiresAt : null;
}

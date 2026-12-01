import { and, count, eq, gt, inArray, sql } from "drizzle-orm";
import { db, transact } from "../db/client";
import { artists, trackArtists, tracks } from "../db/schema";
import { mergeArtistTx } from "../admin/catalogue.repo";
import { billing } from "./billing";
import { getOrCreateArtistTx } from "./repo";
import { inParallel } from "../util";
import { logger } from "../../shared/log";

const log = logger("catalog-unbill");

type Plan = { id: number; name: string; artist: string; guests: string[]; tracks: number };
const PAGE_SIZE = 200;
const CONCURRENCY = 2;

/** Artists named after a joint credit ("Toby Fox feat. Camellia", "Bladee & Ecco2K"), and who that credit really is. */
export async function plans(): Promise<Plan[]> {
  const shared = sql`${artists.name} ~* ${"\\s(feat\\.?|ft\\.?|featuring)\\s|[,;]|\\s(&|/|\\+|x|×|and|with|vs\\.?)\\s"}`;
  const out: Plan[] = [];
  let after = 0;
  for (;;) {
    const page = db.$with("candidates").as(
      db
        .select({ id: artists.id, name: artists.name })
        .from(artists)
        .where(and(shared, gt(artists.id, after)))
        .orderBy(artists.id)
        .limit(PAGE_SIZE)
    );
    const rows = await db
      .with(page)
      .select({ id: page.id, name: page.name, tracks: count(tracks.id) })
      .from(page)
      .leftJoin(tracks, eq(tracks.artistId, page.id))
      .groupBy(page.id, page.name)
      .orderBy(page.id);
    const part: Plan[] = [];
    await inParallel(
      CONCURRENCY,
      rows.map((r, index) => async () => {
        const b = await billing(r.name, "");
        if (b.artist !== r.name || b.guests.length) part[index] = { ...r, ...b };
      })
    );
    out.push(...part.filter(Boolean));
    if (rows.length < PAGE_SIZE) return out;
    after = rows[rows.length - 1]!.id;
  }
}

/** Folds the joint artist into the lead one and credits the others on each of its tracks. */
export function apply(p: Plan) {
  return transact(async (tx) => {
    const titles = await tx.select({ t: tracks.titleNorm }).from(tracks).where(eq(tracks.artistId, p.id));
    const lead = await getOrCreateArtistTx(tx, p.artist);
    if (lead === p.id) throw new Error("the lead artist is the joint one");
    const merged = await mergeArtistTx(tx, p.id, lead);
    const moved = titles.length
      ? await tx
          .select({ id: tracks.id })
          .from(tracks)
          .where(
            and(
              eq(tracks.artistId, lead),
              inArray(
                tracks.titleNorm,
                titles.map((r) => r.t)
              )
            )
          )
      : [];
    for (const [i, name] of p.guests.entries()) {
      const guest = await getOrCreateArtistTx(tx, name);
      if (guest === lead || !moved.length) continue;
      await tx
        .insert(trackArtists)
        .values(moved.map((t) => ({ trackId: t.id, artistId: guest, position: i + 1 })))
        .onConflictDoNothing();
    }
    return { lead, ...merged, credited: moved.length };
  });
}

export async function applyAll(found: Plan[], run: (p: Plan) => Promise<unknown> = apply): Promise<void> {
  await inParallel(
    CONCURRENCY,
    found.map((p) => async () => {
      try {
        log.info("Joint artist folded", { ...p, done: await run(p) });
      } catch (e) {
        log.error("Joint artist fold failed", { ...p, error: String(e) });
      }
    })
  );
}

if (import.meta.main) {
  const go = process.argv.includes("--apply");
  const found = await plans();
  if (!go) {
    for (const p of found) log.info("Joint artist plan", { ...p });
  } else {
    await applyAll(found);
  }
  process.exit(0);
}

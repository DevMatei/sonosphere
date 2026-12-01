import { catRows, describe, merge, type Actor } from "../admin/catalogue.repo";
import { exclusive, getJson, setJson } from "../kv";
import * as repo from "./repo";
import * as src from "./sources";
import { AUTOMATIC_ACTOR } from "../../shared/admin";

const AUTOMATIC: Actor = { id: null, username: AUTOMATIC_ACTOR };
const SINGLES_AFTER = "metadata-singles-after";
const CURSOR_TTL = 86_400_000;
const SINGLE_BATCH = 20;
const FOLD_BUDGET_MS = 1500;

async function typeAlbums() {
  const rows = await repo.untypedAlbums(src.mbLocal() ? 500 : 5);
  if (!rows.length) return;
  const types = await src.mbReleaseTypes(rows.map((r) => r.mbid!));
  await repo.setReleaseTypes(new Map(rows.map((r) => [r.id, (types.get(r.mbid!) ?? "").toLowerCase()])));
}

// a single that came out again on an album is that album's track, so its scrobbles and page go there
async function foldSingles() {
  const after = (await getJson<number>(SINGLES_AFTER)) ?? 0;
  const rows = await repo.singlesOnAlbums(after, SINGLE_BATCH);
  const ids = rows.flatMap(({ single, album }) => (album === null ? [single] : [single, album]));
  const albums = await catRows("album", [...new Set(ids)]);
  const until = performance.now() + FOLD_BUDGET_MS;
  let last = after;
  for (const { single, album } of rows) {
    if (last !== after && performance.now() >= until) break;
    last = single;
    if (album === null) continue;
    const s = albums.get(single);
    const d = albums.get(album);
    if (!s || !d) continue;
    await merge("album", single, album, AUTOMATIC, () => ({
      action: "catalogue.merge",
      targetType: "album",
      targetId: album,
      label: `${describe(s)} → ${describe(d)}`,
      note: "Single also released on this album",
      data: { source: single },
    }));
  }
  // Revisit older singles after reaching the end, since destinations can gain tracks later.
  const next = rows.length === SINGLE_BATCH || (rows.length && last !== rows.at(-1)?.single) ? last : 0;
  await setJson(SINGLES_AFTER, next, CURSOR_TTL);
}

export async function singlesBackfill() {
  await exclusive("metadata-singles", 5 * 60_000, async () => {
    await typeAlbums();
    await foldSingles();
  });
}

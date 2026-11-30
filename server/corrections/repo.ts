import { eq, sql } from "drizzle-orm";
import { db, transact, type Tx } from "../db/client";
import { albums, artists, meta, tracks } from "../db/schema";
import { norm } from "../util";

/** `fix` keeps the name and changes its capitals, `move` is a different name. */
export type Titles = { fix: Map<string, string>; move: Map<string, string> };
export type Renames = { artistCase: Map<string, string>; artistMove: Map<string, string>; titles: Map<string, Titles> };
export type SweepResult = { fixed: number; renamed: number; clashes: number };
const STATUS = "corrections";

type Table = typeof albums | typeof tracks;
type Fix = { artist: string; source: string; name: string };
type Move = Fix & { target: string };
type Counted = { renamed: number; clashes: number };

const counted = (rows: { renamed: number; clashes: number } | undefined): Counted => ({
  renamed: Number(rows?.renamed ?? 0),
  clashes: Number(rows?.clashes ?? 0),
});

function rulesOf(titles: Map<string, Titles>) {
  const fix: Fix[] = [];
  const move: Move[] = [];
  for (const [artist, t] of titles) {
    for (const [source, name] of t.fix) fix.push({ artist, source, name });
    for (const [source, name] of t.move) move.push({ artist, source, name, target: norm(name) });
  }
  return { fix, move };
}

async function recaseArtists(tx: Tx, rules: Map<string, string>): Promise<number> {
  if (!rules.size) return 0;
  const rows = await tx.execute<{ id: number }>(sql`
    UPDATE ${artists}
    SET name = rule.name
    FROM unnest(${sql.param([...rules.keys()])}::text[], ${sql.param([...rules.values()])}::text[]) AS rule(source, name)
    WHERE ${artists.nameNorm} = rule.source AND ${artists.name} <> rule.name
    RETURNING ${artists.id}
  `);
  return rows.length;
}

async function moveArtists(tx: Tx, rules: Map<string, string>): Promise<Counted> {
  if (!rules.size) return { renamed: 0, clashes: 0 };
  const source = [...rules.keys()];
  const name = [...rules.values()];
  const target = name.map(norm);
  const [result] = await tx.execute<Counted>(sql`
    WITH candidates AS (
      SELECT rule.source, rule.name, rule.target, rule.ord,
        EXISTS (SELECT 1 FROM ${artists} AS found WHERE found.name_norm = rule.source) AS present,
        EXISTS (SELECT 1 FROM ${artists} AS found WHERE found.name_norm = rule.target) AS blocked
      FROM unnest(${sql.param(source)}::text[], ${sql.param(name)}::text[], ${sql.param(target)}::text[])
        WITH ORDINALITY AS rule(source, name, target, ord)
    ),
    rules AS (
      SELECT candidates.*,
        CASE WHEN present AND NOT blocked THEN
          ROW_NUMBER() OVER (PARTITION BY target, present AND NOT blocked ORDER BY ord)
        END AS rank
      FROM candidates
    ),
    moved AS (
      UPDATE ${artists} AS artist
      SET name = rule.name, name_norm = rule.target
      FROM rules AS rule
      WHERE artist.name_norm = rule.source AND rule.rank = 1
      RETURNING artist.id
    )
    SELECT
      (SELECT count(*) FROM moved) AS renamed,
      (SELECT count(*) FROM rules WHERE present AND (blocked OR rank <> 1)) AS clashes
  `);
  return counted(result);
}

async function recaseTitles(tx: Tx, table: Table, rules: Fix[]): Promise<number> {
  if (!rules.length) return 0;
  const rows = await tx.execute<{ id: number }>(sql`
    WITH rules AS (
      SELECT artist.id AS artist_id, rule.source, rule.name
      FROM unnest(${sql.param(rules.map((r) => r.artist))}::text[], ${sql.param(rules.map((r) => r.source))}::text[], ${sql.param(rules.map((r) => r.name))}::text[])
        AS rule(artist, source, name)
      JOIN ${artists} AS artist ON artist.name_norm = rule.artist
    )
    UPDATE ${table} AS entry
    SET title = rule.name
    FROM rules AS rule
    WHERE entry.artist_id = rule.artist_id AND entry.title_norm = rule.source AND entry.title <> rule.name
    RETURNING entry.id
  `);
  return rows.length;
}

async function moveTitles(tx: Tx, table: Table, rules: Move[]): Promise<Counted> {
  if (!rules.length) return { renamed: 0, clashes: 0 };
  const [result] = await tx.execute<Counted>(sql`
    WITH candidates AS (
      SELECT artist.id AS artist_id, rule.source, rule.name, rule.target, rule.ord,
        EXISTS (SELECT 1 FROM ${table} AS found WHERE found.artist_id = artist.id AND found.title_norm = rule.source) AS present,
        EXISTS (SELECT 1 FROM ${table} AS found WHERE found.artist_id = artist.id AND found.title_norm = rule.target) AS blocked
      FROM unnest(${sql.param(rules.map((r) => r.artist))}::text[], ${sql.param(rules.map((r) => r.source))}::text[], ${sql.param(rules.map((r) => r.name))}::text[], ${sql.param(rules.map((r) => r.target))}::text[])
        WITH ORDINALITY AS rule(artist, source, name, target, ord)
      JOIN ${artists} AS artist ON artist.name_norm = rule.artist
    ),
    rules AS (
      SELECT candidates.*,
        CASE WHEN present AND NOT blocked THEN
          ROW_NUMBER() OVER (PARTITION BY artist_id, target, present AND NOT blocked ORDER BY ord)
        END AS rank
      FROM candidates
    ),
    moved AS (
      UPDATE ${table} AS entry
      SET title = rule.name, title_norm = rule.target
      FROM rules AS rule
      WHERE entry.artist_id = rule.artist_id AND entry.title_norm = rule.source AND rule.rank = 1
      RETURNING entry.id
    )
    SELECT
      (SELECT count(*) FROM moved) AS renamed,
      (SELECT count(*) FROM rules WHERE present AND (blocked OR rank <> 1)) AS clashes
  `);
  return counted(result);
}

export async function applied(): Promise<string | null> {
  const [row] = await db.select({ value: meta.value }).from(meta).where(eq(meta.key, STATUS)).limit(1);
  return row?.value ?? null;
}

/**
 * Renames only, all or nothing: when the corrected name already exists as a separate entry the two are left
 * alone and counted as a clash. `status` gives the text saved as the record of this sweep.
 */
export async function sweep(r: Renames, status: (result: SweepResult) => string): Promise<SweepResult> {
  return transact(async (tx) => {
    let fixed = await recaseArtists(tx, r.artistCase);
    const movedArtists = await moveArtists(tx, r.artistMove);
    let renamed = movedArtists.renamed;
    let clashes = movedArtists.clashes;

    const rules = rulesOf(r.titles);
    for (const table of [albums, tracks] as const) {
      fixed += await recaseTitles(tx, table, rules.fix);
      const movedTitles = await moveTitles(tx, table, rules.move);
      renamed += movedTitles.renamed;
      clashes += movedTitles.clashes;
    }

    const result = { fixed, renamed, clashes };
    const value = status(result);
    await tx.insert(meta).values({ key: STATUS, value }).onConflictDoUpdate({ target: meta.key, set: { value } });
    return result;
  });
}

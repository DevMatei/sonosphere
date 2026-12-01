import { and, count, eq, gt, isNotNull, lt, min, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, transact } from "../db/client";
import { inviteTokens, invites, userArtists, users } from "../db/schema";
import { getJson, setJson } from "../kv";
import { now } from "../util";
import { publicCols, publicUser } from "../users/repo";
import { withCosmetics } from "../users/appearance";
import type { InviteLeader } from "../../shared/invites";

const invitee = alias(users, "invitee");

// Only accounts someone actually uses count, so a pile of throwaway sign-ups climbs nothing.
const counted = and(
  eq(invitee.banned, false),
  eq(invitee.suspended, false),
  isNotNull(invitee.emailVerifiedAt),
  sql`EXISTS (SELECT 1 FROM ${userArtists} WHERE ${userArtists.userId} = ${invitee.id})`
);

const tallies = () =>
  db
    .select({ inviterId: invites.inviterId, n: count().as("n"), since: min(invites.createdAt).as("since") })
    .from(invites)
    .innerJoin(invitee, eq(invitee.id, invites.userId))
    .where(counted)
    .groupBy(invites.inviterId)
    .as("t");

const TALLIES_KEY = "invites:tallies";
const TALLIES_TTL = 60_000;

async function loadTallies() {
  const t = tallies();
  return db
    .select({
      ...publicCols,
      banned: users.banned,
      suspended: users.suspended,
      invited: t.n,
      since: t.since,
    })
    .from(t)
    .innerJoin(users, eq(users.id, t.inviterId));
}

async function cachedTallies(): Promise<Awaited<ReturnType<typeof loadTallies>>> {
  const shared = await getJson<Awaited<ReturnType<typeof loadTallies>>>(TALLIES_KEY);
  if (shared) return shared;
  const rows = await loadTallies();
  void setJson(TALLIES_KEY, rows, TALLIES_TTL);
  return rows;
}

export async function saveToken(hash: string, inviterId: number, expiresAt: number): Promise<void> {
  await db.delete(inviteTokens).where(lt(inviteTokens.expiresAt, now()));
  await db.insert(inviteTokens).values({ hash, inviterId, expiresAt });
}

const validToken = (hash: string, inviterId: number, at: number) =>
  and(eq(inviteTokens.hash, hash), eq(inviteTokens.inviterId, inviterId), gt(inviteTokens.expiresAt, at));

export async function hasToken(hash: string, inviterId: number, at = now()): Promise<boolean> {
  const [token] = await db
    .select({ hash: inviteTokens.hash })
    .from(inviteTokens)
    .where(validToken(hash, inviterId, at));
  return !!token;
}

export async function consumeToken(hash: string, inviterId: number, userId: number, at: number): Promise<void> {
  await transact(async (tx) => {
    const [token] = await tx
      .delete(inviteTokens)
      .where(validToken(hash, inviterId, at))
      .returning({ inviterId: inviteTokens.inviterId });
    if (!token || inviterId === userId) return;
    const [inviter] = await tx.select({ banned: users.banned }).from(users).where(eq(users.id, inviterId));
    if (!inviter || inviter.banned) return;
    await tx.insert(invites).values({ userId, inviterId, createdAt: at }).onConflictDoNothing();
  });
}

export async function inviteCount(inviterId: number): Promise<number> {
  const rows = await cachedTallies();
  return rows.find((r) => r.id === inviterId)?.invited ?? 0;
}

export async function leaders(limit: number): Promise<InviteLeader[]> {
  const rows = (await cachedTallies())
    .filter((r) => !r.banned && !r.suspended)
    .sort((a, b) => b.invited - a.invited || (a.since ?? 0) - (b.since ?? 0))
    .slice(0, limit)
    .map(({ banned: _banned, suspended: _suspended, since: _since, ...row }) => row);
  const withAppearance = await withCosmetics(rows);
  return withAppearance.map((r) => ({ ...publicUser(r), invited: r.invited }));
}

export async function inviteCounts(): Promise<Map<number, number>> {
  const rows = await cachedTallies();
  return new Map(rows.map((r) => [r.id, r.invited]));
}

export async function inviterNames(): Promise<{ name: string; invited: number }[]> {
  return (await cachedTallies())
    .filter((r) => !r.banned && !r.suspended)
    .map((r) => ({ name: r.username, invited: r.invited }));
}

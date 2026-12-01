import { and, eq, sql } from "drizzle-orm";
import { type Conn, db } from "./db/client";
import { leaseFences } from "./db/schema";
import { exclusive, type Lease, LeaseLost } from "./kv";

/** Checks inside a write transaction that no newer owner has taken the lease; the commit then cannot race one. */
export type Fence = (tx: Conn) => Promise<void>;

export async function takeFence(name: string): Promise<Fence> {
  const [row] = await db
    .insert(leaseFences)
    .values({ name, generation: 1 })
    .onConflictDoUpdate({ target: leaseFences.name, set: { generation: sql`${leaseFences.generation} + 1` } })
    .returning({ generation: leaseFences.generation });
  const generation = row!.generation;
  return async (tx) => {
    // FOR SHARE makes a new owner's bump wait for this transaction, so it either commits first or sees the bump.
    const [current] = await tx
      .select({ name: leaseFences.name })
      .from(leaseFences)
      .where(and(eq(leaseFences.name, name), eq(leaseFences.generation, generation)))
      .for("share");
    if (!current) throw new LeaseLost(name);
  };
}

/** Like exclusive(), for jobs whose writes must not commit once a newer owner holds the lease. */
export function fencedExclusive<T>(
  name: string,
  ttlMs: number,
  job: (lease: Lease, fence: Fence) => Promise<T>
): Promise<T | null> {
  return exclusive(name, ttlMs, async (lease) => {
    const fence = await takeFence(name);
    return job(lease, async (tx) => {
      lease.check();
      await fence(tx);
    });
  });
}

import { and, inArray } from "drizzle-orm";
import { transact } from "../db/client";
import { pairsIn } from "../db/dialect";
import { userCosmetics, userEquipped, users } from "../db/schema";
import { inviteGrant, INVITE_GRANT_NOTE, seedCatalog } from "../cosmetics/catalog";
import { now } from "../util";
import { inviteCounts } from "./repo";
import { INVITE_TIERS, tierFor } from "../../shared/invites";

export async function syncInviteCosmetics() {
  const counts = await inviteCounts();
  const want = [...counts].flatMap(([userId, invited]) =>
    INVITE_TIERS.slice(0, tierFor(invited) + 1).flatMap((tier) =>
      tier.cosmetics.map((cosmeticId) => ({ userId, cosmeticId }))
    )
  );
  const key = (r: { userId: number; cosmeticId: string }) => `${r.userId}:${r.cosmeticId}`;
  const wanted = new Set(want.map(key));
  await transact(async (tx) => {
    await seedCatalog(tx);
    const held = await tx
      .select({ userId: userCosmetics.userId, cosmeticId: userCosmetics.cosmeticId })
      .from(userCosmetics)
      .where(inviteGrant)
      .orderBy(userCosmetics.userId);
    const revocations = Map.groupBy(
      held.filter((r) => !wanted.has(key(r))),
      (r) => r.userId
    );
    const ids = [...revocations.keys()];
    for (let i = 0; i < ids.length; i += 1000) {
      const batch = ids.slice(i, i + 1000);
      await tx
        .select({ id: users.id })
        .from(users)
        .where(inArray(users.id, batch))
        .orderBy(users.id)
        .for("no key update");
      const pairs = batch.flatMap((id) => revocations.get(id)!.map((r) => [id, r.cosmeticId] as const));
      const revoked = await tx
        .delete(userCosmetics)
        .where(and(pairsIn(userCosmetics.userId, userCosmetics.cosmeticId, pairs), inviteGrant))
        .returning({ userId: userCosmetics.userId, cosmeticId: userCosmetics.cosmeticId });
      if (!revoked.length) continue;
      await tx.delete(userEquipped).where(
        pairsIn(
          userEquipped.userId,
          userEquipped.cosmeticId,
          revoked.map((r) => [r.userId, r.cosmeticId])
        )
      );
    }
    if (want.length)
      await tx
        .insert(userCosmetics)
        .values(want.map((r) => ({ ...r, grantedAt: now(), note: INVITE_GRANT_NOTE })))
        .onConflictDoNothing();
  });
}

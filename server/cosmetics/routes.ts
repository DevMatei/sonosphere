import { and, eq, inArray, sql } from "drizzle-orm";
import { COSMETICS, COSMETIC_SLOTS, type CosmeticsState } from "../../shared/cosmetics";
import { db, transact } from "../db/client";
import { cosmetics, userCosmetics, userEquipped, users } from "../db/schema";
import { invalidateSessionViewer } from "../auth/session";
import { auditManyTx, type AuditEntry } from "../site/audit";
import { inviteGrant, seedCatalog } from "./catalog";
import { adminOnly, need } from "../guards";
import { bad, missing, Router } from "../http";
import { now } from "../util";
import { findByName } from "../users/repo";

export const router = new Router();
async function state({
  id,
  showCosmetics,
}: Pick<typeof users.$inferSelect, "id" | "showCosmetics">): Promise<CosmeticsState> {
  const [owned, [equipment]] = await Promise.all([
    db.select({ id: userCosmetics.cosmeticId }).from(userCosmetics).where(eq(userCosmetics.userId, id)),
    db
      .select({
        equipped: sql<CosmeticsState["equipped"]>`coalesce(json_agg(json_build_object(
          'slot', ${userEquipped.slot}, 'id', ${userEquipped.cosmeticId}, 'options', ${userEquipped.options}::json
        )), '[]'::json)`,
      })
      .from(userEquipped)
      .where(eq(userEquipped.userId, id)),
  ]);
  const ownedIds = new Set(owned.map((item) => item.id));
  return {
    owned: COSMETICS.filter((item) => ownedIds.has(item.id)),
    equipped: equipment.equipped,
    showCosmetics,
  };
}
router.get<CosmeticsState>("/api/me/cosmetics", (c) => state(need(c)));
router.patch<CosmeticsState>("/api/me/cosmetics", async (c) => {
  const u = need(c);
  if (c.body.showCosmetics !== undefined) {
    if (typeof c.body.showCosmetics !== "boolean") return bad("chooseWhetherShowAnimations");
    await db.update(users).set({ showCosmetics: c.body.showCosmetics }).where(eq(users.id, u.id));
    invalidateSessionViewer(u.id);
    return state({ id: u.id, showCosmetics: c.body.showCosmetics });
  } else {
    const slot = String(c.body.slot);
    if (!COSMETIC_SLOTS.some((value) => value === slot)) return bad("chooseCosmeticSlot");
    await transact(async (tx) => {
      // Serialize grants, revokes and equipment for this user.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, u.id)).for("update");
      if (c.body.id === null) {
        await tx.delete(userEquipped).where(and(eq(userEquipped.userId, u.id), eq(userEquipped.slot, slot)));
        return;
      }
      const item = COSMETICS.find((x) => x.id === c.body.id && x.slot === slot) ?? bad("chooseCosmetic");
      const [catalogItem] = await tx
        .select({ enabled: cosmetics.enabled })
        .from(cosmetics)
        .where(eq(cosmetics.id, item.id));
      if (!catalogItem?.enabled) return bad("cosmeticUnavailable");
      const [own] = await tx
        .select({ id: userCosmetics.cosmeticId })
        .from(userCosmetics)
        .where(and(eq(userCosmetics.userId, u.id), eq(userCosmetics.cosmeticId, item.id)));
      if (!own) return bad("askAdminCosmeticFirst");
      const color = c.body.color;
      if (item.colors.length && (typeof color !== "string" || !item.colors.includes(color)))
        return bad("chooseAllowedColor");
      const value = {
        userId: u.id,
        slot,
        cosmeticId: item.id,
        options: JSON.stringify(item.colors.length ? { color } : {}),
      };
      await tx
        .insert(userEquipped)
        .values(value)
        .onConflictDoUpdate({ target: [userEquipped.userId, userEquipped.slot], set: value });
    });
  }
  return state(u);
});
router.get("/api/admin/cosmetics", async (c) => {
  adminOnly(c, "cosmetics.manage");
  const user = (await findByName(c.q.get("name") ?? "")) ?? missing("userNotFound");
  return {
    catalog: COSMETICS,
    user: { id: user.id, username: user.username },
    state: await state(user),
  };
});
router.post("/api/admin/cosmetics", async (c) => {
  const admin = adminOnly(c, "cosmetics.manage");
  const username = c.body.username;
  if (typeof username !== "string" || !username.trim() || username.length > 100) return bad("chooseUser");
  const ids = Array.isArray(c.body.ids) ? c.body.ids : [];
  const action = c.body.action;
  if (action !== "grant" && action !== "revoke" && action !== "apply") return bad("chooseCosmeticAction");
  if ((action !== "apply" && !ids.length) || ids.length > COSMETICS.length)
    return bad("tooManyCosmetics", { max: COSMETICS.length });
  if (c.body.note !== undefined && (typeof c.body.note !== "string" || c.body.note.length > 500))
    return bad("notesMustMost500Characters");
  if (!ids.every((id) => COSMETICS.some((x) => x.id === id))) return bad("unknownCosmetic");
  const user = (await findByName(username.trim())) ?? missing("userNotFound");
  const note = String(c.body.note ?? "")
    .trim()
    .slice(0, 500);
  await transact(async (tx) => {
    await seedCatalog(tx);
    await tx.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for("no key update");
    const owned = await tx
      .select({ cosmeticId: userCosmetics.cosmeticId })
      .from(userCosmetics)
      .where(eq(userCosmetics.userId, user.id));
    const ownedIds = new Set(owned.map((item) => item.cosmeticId));
    const selected = new Set(ids as string[]);
    const changes =
      action === "apply"
        ? COSMETICS.filter((item) => ownedIds.has(item.id) !== selected.has(item.id)).map((item) => item.id)
        : [...selected];
    const grants: string[] = [];
    const revokes: string[] = [];
    const audits: AuditEntry[] = [];
    for (const id of changes) {
      const change = action === "apply" ? (selected.has(id) ? "grant" : "revoke") : action;
      if (change === "grant") grants.push(id);
      else revokes.push(id);
      audits.push({
        action: `cosmetics.${change}`,
        targetType: "user",
        targetId: user.id,
        subjectId: user.id,
        label: user.username,
        note,
        data: { cosmeticId: id },
      });
    }
    if (revokes.length) {
      await tx
        .delete(userEquipped)
        .where(and(eq(userEquipped.userId, user.id), inArray(userEquipped.cosmeticId, revokes)));
      await tx
        .delete(userCosmetics)
        .where(and(eq(userCosmetics.userId, user.id), inArray(userCosmetics.cosmeticId, revokes)));
    }
    if (grants.length) {
      const grant = { grantedAt: now(), grantedBy: c.actor?.id ?? admin.id, note };
      await tx
        .insert(userCosmetics)
        .values(grants.map((cosmeticId) => ({ userId: user.id, cosmeticId, ...grant })))
        .onConflictDoUpdate({
          target: [userCosmetics.userId, userCosmetics.cosmeticId],
          set: grant,
          setWhere: inviteGrant,
        });
    }
    await auditManyTx(tx, c.actor ?? admin, audits);
  });
  return { ok: true };
});

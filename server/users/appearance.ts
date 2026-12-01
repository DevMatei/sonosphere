import { and, eq, inArray, sql } from "drizzle-orm";
import type { CosmeticSlot, EquippedCosmetic } from "../../shared/cosmetics";
import { isUsernameFont, type UserAppearance } from "../../shared/username-fonts";
import { db } from "../db/client";
import { cosmetics, userCosmetics, userEquipped, users } from "../db/schema";

export async function appearanceFor(id: number): Promise<UserAppearance> {
  const [[row], equipped] = await Promise.all([
    db.select(styleCols).from(users).where(eq(users.id, id)),
    cosmeticsFor([id]),
  ]);
  return userAppearance(row ? { ...row, cosmetics: equipped.get(id) ?? [] } : {});
}

export const styleCols = {
  showCosmetics: sql<boolean>`coalesce(${users.showCosmetics}, true)`,
  usernameFont: users.usernameFont,
  profileAccent: users.profileAccent,
  profileAccentEnd: users.profileAccentEnd,
};

export const appearanceCols = {
  ...styleCols,
  cosmetics: sql<
    EquippedCosmetic[]
  >`coalesce((select json_agg(json_build_object('slot', e.slot, 'id', e.cosmetic_id, 'options', e.options::json)) from user_equipped e join cosmetics c on c.id = e.cosmetic_id and c.enabled = true join user_cosmetics owned on owned.user_id = e.user_id and owned.cosmetic_id = e.cosmetic_id where e.user_id = "users"."id"), '[]'::json)`,
};

export async function cosmeticsFor(ids: number[]): Promise<Map<number, EquippedCosmetic[]>> {
  const equipped = new Map<number, EquippedCosmetic[]>();
  if (!ids.length) return equipped;
  const rows = await db
    .select({
      userId: userEquipped.userId,
      slot: userEquipped.slot,
      id: userEquipped.cosmeticId,
      options: userEquipped.options,
    })
    .from(userEquipped)
    .innerJoin(cosmetics, and(eq(cosmetics.id, userEquipped.cosmeticId), eq(cosmetics.enabled, true)))
    .innerJoin(
      userCosmetics,
      and(eq(userCosmetics.userId, userEquipped.userId), eq(userCosmetics.cosmeticId, userEquipped.cosmeticId))
    )
    .where(inArray(userEquipped.userId, ids));
  for (const row of rows) {
    const item: EquippedCosmetic = {
      slot: row.slot as CosmeticSlot,
      id: row.id,
      options: JSON.parse(row.options) as EquippedCosmetic["options"],
    };
    const list = equipped.get(row.userId);
    if (list) list.push(item);
    else equipped.set(row.userId, [item]);
  }
  return equipped;
}

export async function withCosmetics<T extends { id: number }>(
  rows: T[]
): Promise<(T & { cosmetics: EquippedCosmetic[] })[]> {
  const equipped = await cosmeticsFor(rows.map((row) => row.id));
  return rows.map((row) => ({ ...row, cosmetics: equipped.get(row.id) ?? [] }));
}

export function userAppearance(u: {
  cosmetics?: EquippedCosmetic[];
  showCosmetics?: boolean;
  usernameFont?: string | null;
  profileAccent?: string | null;
  profileAccentEnd?: string | null;
}): UserAppearance {
  return {
    cosmetics: u.cosmetics,
    showCosmetics: u.showCosmetics ?? true,
    usernameFont: isUsernameFont(u.usernameFont) ? u.usernameFont : "default",
    profileAccent: u.profileAccent ?? null,
    profileAccentEnd: u.profileAccentEnd ?? null,
  };
}

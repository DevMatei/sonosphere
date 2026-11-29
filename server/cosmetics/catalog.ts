import { and, eq, isNull } from "drizzle-orm";
import { COSMETICS } from "../../shared/cosmetics";
import type { Tx } from "../db/client";
import { cosmetics, userCosmetics } from "../db/schema";

export const INVITE_GRANT_NOTE = "invite tier";
export const inviteGrant = and(isNull(userCosmetics.grantedBy), eq(userCosmetics.note, INVITE_GRANT_NOTE));

export const seedCatalog = (tx: Tx) =>
  tx
    .insert(cosmetics)
    .values(COSMETICS.map((x) => ({ ...x, variants: JSON.stringify(x.colors) })))
    .onConflictDoNothing();

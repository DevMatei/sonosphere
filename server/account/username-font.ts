import { Router } from "../http";
import { db } from "../db/client";
import { users } from "../db/schema";
import { eq } from "drizzle-orm";
import { appearanceCols, userAppearance } from "../users/appearance";
import { usernameOwner } from "./usernames";
import type { UserAppearance } from "../../shared/username-fonts";

export const router = new Router();

// Name-only references (wiki history, playlist owners) don't carry a full user payload.
router.get<UserAppearance>("/api/user/appearance", async (c) => {
  const [appearance] = await db
    .select({ ...appearanceCols, banned: users.banned })
    .from(users)
    .where(eq(users.id, usernameOwner(c.q.get("name") ?? "")));
  return !appearance || appearance.banned ? {} : userAppearance(appearance);
});

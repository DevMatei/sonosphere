import type { QuarantinedMirrors, RelayDelivery } from "../../shared/relay";
import type { Ok } from "../../shared/admin";
import { adminOnly, owner, staff } from "../guards";
import { bad, fail, int, missing, paging, Router, throttle } from "../http";
import { quarantinedMirrors, relayDelivery, retryRelayMirror } from "./mirrors";

export const router = new Router({ jsonOnly: true });

router.get<RelayDelivery>("/api/apps/relay-delivery", (c) => relayDelivery(owner(c).id));

router.get<QuarantinedMirrors>("/api/admin/relay-mirrors", (c) => {
  owner(c);
  staff(c);
  adminOnly(c, "database.manage");
  const { limit, offset } = paging(c.q, 25, 100);
  if (offset > 2_147_483_647) bad("invalidRelayMirror");
  return quarantinedMirrors(limit, offset);
});

router.post<Ok>("/api/admin/relay-mirrors/:id/retry", async (c) => {
  owner(c);
  staff(c);
  const actor = adminOnly(c, "database.manage");
  const id = int(c.params[0]);
  if (id === null || id < 1 || id > 2_147_483_647) return missing("relayMirrorUnavailable");
  const attempts = c.body.attempts;
  if (typeof attempts !== "number" || !Number.isInteger(attempts) || attempts < 0 || attempts > 2_147_483_647)
    return bad("invalidRelayMirror");
  await throttle(`relay-mirror-retry:${actor.id}`, 20, 60);
  if (!(await retryRelayMirror(id, attempts, actor))) return fail(409, "relayMirrorUnavailable");
  return { ok: true };
});

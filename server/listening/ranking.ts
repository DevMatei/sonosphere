import { and, eq, isNotNull, lte, or } from "drizzle-orm";
import { users } from "../db/schema";
import { now } from "../util";

const DAY = 86_400;

export function chartEligible(at = now()) {
  return and(
    eq(users.banned, false),
    eq(users.suspended, false),
    or(lte(users.registeredAt, at - 7 * DAY), and(lte(users.registeredAt, at - DAY), isNotNull(users.emailVerifiedAt)))
  )!;
}

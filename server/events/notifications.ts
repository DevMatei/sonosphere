import { and, eq, inArray, ne, notExists, sql } from "drizzle-orm";
import type { Tx } from "../db/client";
import { blocks, eventAttendance, events, notifications, users } from "../db/schema";
import { now } from "../util";
import { EVENT_CHANGE, type EventNotice } from "../../shared/event-notifications";

export const eventNoticeFields = {
  id: events.id,
  title: events.title,
  startsAt: events.startsAt,
  timezone: events.timezone,
  timeKnown: events.timeKnown,
  venue: events.venue,
  city: events.city,
  country: events.country,
};

type EventSnapshot = Pick<typeof events.$inferSelect, keyof typeof eventNoticeFields>;

export function changedEvent(before: EventSnapshot, after: Omit<EventSnapshot, "id">): EventNotice | null {
  const schedule = ({ startsAt, timezone, timeKnown }: Omit<EventSnapshot, "id">) => ({
    startsAt,
    timezone,
    timeKnown,
  });
  const location = ({ venue, city, country }: Omit<EventSnapshot, "id">) => ({ venue, city, country });
  const dateChanged =
    before.startsAt !== after.startsAt || before.timezone !== after.timezone || before.timeKnown !== after.timeKnown;
  const placeChanged = before.venue !== after.venue || before.city !== after.city || before.country !== after.country;
  if (!dateChanged && !placeChanged) return null;
  return {
    eventId: before.id,
    title: after.title,
    schedule: dateChanged ? [schedule(before), schedule(after)] : undefined,
    location: placeChanged ? [location(before), location(after)] : undefined,
  };
}

export async function storeEventNotice(tx: Tx, notice: EventNotice, actorId: number | null = null) {
  const unblocked =
    actorId === null
      ? undefined
      : notExists(
          tx
            .select({ one: sql`1` })
            .from(blocks)
            .where(and(eq(blocks.blockerId, eventAttendance.userId), eq(blocks.blockedId, actorId)))
        );
  const data = JSON.stringify(notice);
  const createdAt = now();
  const recipients = tx
    .select({ userId: eventAttendance.userId })
    .from(eventAttendance)
    .innerJoin(users, eq(users.id, eventAttendance.userId))
    .where(
      and(
        eq(eventAttendance.eventId, notice.eventId),
        inArray(eventAttendance.status, ["going", "interested"]),
        eq(users.banned, false),
        actorId === null ? undefined : ne(eventAttendance.userId, actorId),
        unblocked
      )
    );
  const rows = await tx.execute<{ id: number; userId: number }>(sql`
    insert into ${notifications} (user_id, type, actor_id, data, created_at)
    select recipient.user_id, ${EVENT_CHANGE}, ${actorId}::integer, ${data}, ${createdAt}::integer
    from (${recipients}) as recipient
    returning id, user_id as "userId"
  `);
  return rows.map(({ id, userId }) => ({
    id,
    userId,
    type: EVENT_CHANGE,
    actorId,
    ownerId: null,
    data,
    createdAt,
    read: false,
  }));
}

import { and, asc, eq, getTableColumns } from "drizzle-orm";
import { db } from "../db/client";
import { eventAttendance, eventCalendarFeeds, events, users } from "../db/schema";
import { digest, first, rid } from "../util";

export const calendarEvent = (id: number) => first(db.select().from(events).where(eq(events.id, id)));

export async function hasCalendarFeed(userId: number): Promise<boolean> {
  return !!(await first(db.select().from(eventCalendarFeeds).where(eq(eventCalendarFeeds.userId, userId))));
}

export async function createCalendarFeed(userId: number): Promise<string> {
  const token = rid(32);
  const tokenHash = digest(token);
  await db.insert(eventCalendarFeeds).values({ userId, tokenHash }).onConflictDoUpdate({
    target: eventCalendarFeeds.userId,
    set: { tokenHash },
  });
  return token;
}

export async function revokeCalendarFeed(userId: number): Promise<void> {
  await db.delete(eventCalendarFeeds).where(eq(eventCalendarFeeds.userId, userId));
}

export async function attendingCalendar(token: string) {
  const rows = await db
    .select({ event: getTableColumns(events) })
    .from(eventCalendarFeeds)
    .innerJoin(users, and(eq(users.id, eventCalendarFeeds.userId), eq(users.banned, false)))
    .leftJoin(eventAttendance, and(eq(eventAttendance.userId, users.id), eq(eventAttendance.status, "going")))
    .leftJoin(events, eq(events.id, eventAttendance.eventId))
    .where(eq(eventCalendarFeeds.tokenHash, digest(token)))
    .orderBy(asc(events.startsAt), asc(events.id));
  return rows.length ? rows.flatMap(({ event }) => (event ? [event] : [])) : null;
}

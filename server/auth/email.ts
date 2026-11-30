import * as Sentry from "@sentry/bun";
import { and, asc, eq, gt, gte, inArray, isNull, lt, lte, notLike, or, sql } from "drizzle-orm";
import { refuseBannedEmail } from "./ips";
import { UNVERIFIED_DAYS } from "../../shared/auth";
import { db, type Conn } from "../db/client";
import { apiSessions, apiTokens, emailTokens, oauthAccounts, sessions, users } from "../db/schema";
import { recordChange } from "../account/history";
import { deleteAccount } from "../account/repo";
import { bad, fail } from "../http";
import { userLocale } from "../i18n";
import { isLocale, type Locale } from "../../shared/i18n/core";
import { enqueue, enqueueMany, send, wakeDelivery } from "../mail";
import * as mail from "../mail/templates";
import { findById, type User } from "../users/repo";
import { digest, first, now, rid } from "../util";
import { emailTaken } from "./repo";

type Kind = "verify" | "change-confirm" | "change-approve" | "reset";
const LIFE: Record<Kind, number> = {
  verify: 3 * 86400,
  "change-confirm": 3 * 86400,
  "change-approve": 3600,
  reset: 3600,
};

async function issue(userId: number, kind: Kind, email: string): Promise<string> {
  const token = rid(32);
  await db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
    if (!user || ((kind === "reset" || kind === "verify") && user.email !== email)) bad("credentialsChangedTryAgain");
    await tx.delete(emailTokens).where(and(eq(emailTokens.userId, userId), eq(emailTokens.kind, kind)));
    await tx.insert(emailTokens).values({
      hash: digest(token),
      userId,
      kind,
      email,
      createdAt: now(),
      expiresAt: now() + LIFE[kind],
    });
  });
  return token;
}

async function take(token: unknown, kinds: Kind[], conn: Conn = db) {
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return null;
  const [row] = await conn
    .delete(emailTokens)
    .where(
      and(eq(emailTokens.hash, digest(token)), inArray(emailTokens.kind, kinds), gte(emailTokens.expiresAt, now()))
    )
    .returning();
  return row ? (row as typeof row & { kind: Kind }) : null;
}

export async function pendingEmail(userId: number): Promise<string | null> {
  const row = await first(
    db
      .select({ email: emailTokens.email })
      .from(emailTokens)
      .where(
        and(
          eq(emailTokens.userId, userId),
          inArray(emailTokens.kind, ["change-confirm", "change-approve"]),
          gt(emailTokens.expiresAt, now())
        )
      )
      .limit(1)
  );
  return row?.email ?? null;
}

export async function sendVerification(u: User, fallback: Locale): Promise<void> {
  if (u.emailVerifiedAt) return;
  const locale = isLocale(u.locale) ? u.locale : fallback;
  await send(mail.verifyMail(locale, u.email, u.username, await issue(u.id, "verify", u.email)));
}

export async function startEmailChange(u: User, email: string): Promise<void> {
  if (await emailTaken(email, u.id)) bad("emailAlreadyUse");
  await refuseBannedEmail(email);
  const token = rid(32);
  await db.transaction(async (tx) => {
    const [current] = await tx.select().from(users).where(eq(users.id, u.id)).for("update");
    if (!current || current.email !== u.email || current.passwordHash !== u.passwordHash)
      bad("credentialsChangedRefreshTryAgain");
    await tx
      .delete(emailTokens)
      .where(and(eq(emailTokens.userId, u.id), inArray(emailTokens.kind, ["change-confirm", "change-approve"])));
    await tx.insert(emailTokens).values({
      hash: digest(token),
      userId: u.id,
      kind: "change-approve",
      email,
      createdAt: now(),
      expiresAt: now() + LIFE["change-approve"],
    });
  });
  await send(mail.approveEmailChangeMail(userLocale(u), u.email, u.username, email, token));
}

export async function confirmEmail(token: unknown): Promise<{ user: User; approvalPending: boolean }> {
  const t = await db.transaction(async (tx) => {
    if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return fail(400, "linkExpiredWasAlreadyUsed");
    const [pending] = await tx
      .select()
      .from(emailTokens)
      .where(eq(emailTokens.hash, digest(token)));
    if (!pending) return fail(400, "linkExpiredWasAlreadyUsed");
    const [before] = await tx.select().from(users).where(eq(users.id, pending.userId)).for("update");
    if (!before) return fail(400, "linkExpiredWasAlreadyUsed");
    const t =
      (await take(token, ["verify", "change-confirm", "change-approve"], tx)) ?? fail(400, "linkExpiredWasAlreadyUsed");
    if (t.kind === "change-approve") {
      // Rotate the secret: access to the new inbox alone cannot approve the change.
      const next = rid(32);
      await tx.insert(emailTokens).values({
        hash: digest(next),
        userId: t.userId,
        kind: "change-confirm",
        email: t.email,
        createdAt: now(),
        expiresAt: now() + LIFE["change-confirm"],
      });
      await enqueue(tx, mail.changeMail(userLocale(before), t.email, before.username, next));
      return { approvalPending: true as const, user: before };
    }
    if (t.kind === "verify") {
      if (before.email !== t.email) fail(400, "linkAddressAccountNoLonger");
      if (!before.emailVerifiedAt) await tx.update(users).set({ emailVerifiedAt: now() }).where(eq(users.id, t.userId));
    }
    if (t.kind === "change-confirm") {
      if (await emailTaken(t.email, t.userId)) fail(400, "emailAlreadyUseByAnother");
      await tx.update(users).set({ email: t.email, emailVerifiedAt: now() }).where(eq(users.id, t.userId));
      await tx.delete(emailTokens).where(eq(emailTokens.userId, t.userId));
      await tx.delete(sessions).where(eq(sessions.userId, t.userId));
      await tx.delete(apiSessions).where(eq(apiSessions.userId, t.userId));
      await tx.delete(apiTokens).where(eq(apiTokens.userId, t.userId));
      await recordChange(t.userId, "email", before.email, t.email, tx);
    }
    return { ...t, approvalPending: false as const, oldEmail: before.email };
  });
  if (t.approvalPending) {
    wakeDelivery();
    return { user: t.user, approvalPending: true };
  }
  const u = (await findById(t.userId)) ?? fail(400, "linkExpiredWasAlreadyUsed");
  if (t.kind === "verify") {
    await send(mail.welcomeMail(userLocale(u), u.email, u.username));
  } else {
    const old = t.oldEmail;
    if (old !== t.email) await send(mail.emailChangedMail(userLocale(u), old, u.username, t.email));
  }
  return { user: (await findById(u.id))!, approvalPending: false };
}

// Silent either way, so addresses cannot be probed.
export async function requestReset(email: string): Promise<void> {
  const u = await first(db.select().from(users).where(eq(users.email, email)).limit(1));
  if (!u || u.banned) return;
  await send(mail.resetMail(userLocale(u), u.email, u.username, await issue(u.id, "reset", u.email)));
}

export async function resetPassword(token: unknown, passwordHash: string): Promise<User> {
  const expired = () => fail(400, "resetLinkExpiredWasAlready");
  const u = await db.transaction(async (tx) => {
    if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return expired();
    const [pending] = await tx
      .select()
      .from(emailTokens)
      .where(eq(emailTokens.hash, digest(token)));
    if (!pending) return expired();
    const [user] = await tx.select().from(users).where(eq(users.id, pending.userId)).for("update");
    const t = (await take(token, ["reset"], tx)) ?? expired();
    if (!user || user.banned || user.email !== t.email) return expired();
    await tx
      .update(users)
      .set({ passwordHash, emailVerifiedAt: user.emailVerifiedAt ?? now() })
      .where(eq(users.id, user.id));
    await tx.delete(emailTokens).where(eq(emailTokens.userId, user.id));
    await tx.delete(sessions).where(eq(sessions.userId, user.id));
    await tx.delete(apiSessions).where(eq(apiSessions.userId, user.id));
    await tx.delete(apiTokens).where(eq(apiTokens.userId, user.id));
    // whoever signed up before the owner proved the address may have left a way back in
    if (!user.emailVerifiedAt) await tx.delete(oauthAccounts).where(eq(oauthAccounts.userId, user.id));
    return user;
  });
  await (u.passwordHash ? passwordChanged(u) : passwordSet(u));
  return (await findById(u.id))!;
}

export const passwordChanged = (u: User) => send(mail.passwordChangedMail(userLocale(u), u.email, u.username));
export const passwordSet = (u: User) => send(mail.passwordSetMail(userLocale(u), u.email, u.username));

export async function dropExpiredEmailTokens(): Promise<void> {
  await db.delete(emailTokens).where(lt(emailTokens.expiresAt, now()));
}
const DAY = 86400;
const WARN_DAYS = [7, 3, 1];
const FINAL_WARNING = (UNVERIFIED_DAYS - 1) * DAY;
const unconfirmed = () =>
  and(isNull(users.emailVerifiedAt), eq(users.isAdmin, false), notLike(users.email, "%.invalid"));

// a warning is owed when one of the thresholds has passed since the last one sent
const owed = (at: number) =>
  or(
    ...WARN_DAYS.map((d) => {
      const threshold = sql`${users.registeredAt} + ${(UNVERIFIED_DAYS - d) * DAY}`;
      return and(
        sql`${threshold} <= ${at}`,
        or(isNull(users.purgeWarnedAt), sql`${users.purgeWarnedAt} < ${threshold}`)
      );
    })
  );

export async function warnUnverified(): Promise<void> {
  const queued = await db.transaction(async (tx) => {
    const at = now();
    const due = await tx
      .select()
      .from(users)
      .where(and(unconfirmed(), lte(users.registeredAt, at - (UNVERIFIED_DAYS - WARN_DAYS[0]!) * DAY), owed(at)))
      .orderBy(asc(users.registeredAt), asc(users.id))
      .limit(200)
      .for("update", { skipLocked: true });
    if (!due.length) return false;

    const warnings = due.map((u) => {
      const token = rid(32);
      const deadline = u.registeredAt + UNVERIFIED_DAYS * DAY;
      const days = Math.max(1, Math.ceil((deadline - at) / DAY));
      return {
        message: mail.purgeWarningMail(userLocale(u), u.email, u.username, days, token),
        verification: {
          hash: digest(token),
          userId: u.id,
          kind: "verify",
          email: u.email,
          createdAt: at,
          expiresAt: at + LIFE.verify,
        },
      };
    });

    const ids = due.map((u) => u.id);
    await tx.delete(emailTokens).where(and(inArray(emailTokens.userId, ids), eq(emailTokens.kind, "verify")));
    await tx.insert(emailTokens).values(warnings.map((warning) => warning.verification));
    await enqueueMany(
      tx,
      warnings.map((warning) => warning.message)
    );
    await tx.update(users).set({ purgeWarnedAt: at }).where(inArray(users.id, ids));
    return true;
  });
  if (queued) wakeDelivery();
}

const PURGE_BATCH_SIZE = 10;
const PURGE_TIMEOUT_MS = 15_000;

// Imported profiles have placeholder addresses (@x.invalid) that can never be confirmed, so they are kept.
// Nobody is deleted until a day after their last warning.
export async function purgeUnverified(): Promise<void> {
  const at = now();
  const eligible = and(
    unconfirmed(),
    lt(users.registeredAt, at - UNVERIFIED_DAYS * DAY),
    gte(users.purgeWarnedAt, sql`${users.registeredAt} + ${FINAL_WARNING}`),
    lte(users.purgeWarnedAt, at - DAY)
  );
  const due = await db
    .select({ id: users.id })
    .from(users)
    .where(eligible)
    .orderBy(asc(users.registeredAt), asc(users.id))
    .limit(PURGE_BATCH_SIZE);
  if (!due.length) return;

  console.log(`purging up to ${due.length} unconfirmed account(s)`);
  let purged = 0;
  let failed = 0;
  for (const u of due) {
    try {
      if (await deleteAccount(u.id, eligible, PURGE_TIMEOUT_MS)) purged++;
    } catch (e) {
      failed++;
      console.error(`purge unconfirmed (user ${u.id}):`, e);
      Sentry.captureException(e);
    }
  }
  console.log(`unconfirmed account purge: ${purged} purged, ${due.length - purged - failed} skipped, ${failed} failed`);
}

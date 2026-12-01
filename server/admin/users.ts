import * as jellyfin from "../jellyfin/service";
import { bad, fail, missing, oneOf, Router } from "../http";
import { ipsOf } from "../auth/ips";
import { adminOnly, staff } from "../guards";
import { configAdminIds, isAdmin, isStaff, roleOf } from "../site/roles";
import { audit, auditTx } from "../site/audit";
import { changeRole } from "../site/repo";
import { like, norm, now } from "../util";
import { disconnect, listeningProfileChanged } from "../realtime";
import { canAct, note, paging } from "./common";
import { requireUser } from "../users/service";
import type { User } from "../users/repo";
import { pagesOf } from "../moderation/repo";
import * as repo from "./users.repo";
import { setProbation, standing } from "../trust/service";
import { me } from "../auth/service";
import { actAsCookie } from "../auth/session";
import { changeUsername, heldUsernames, manageUsernames, usernameStatus } from "../account/usernames";
import type { AdminUsernameStatus } from "../../shared/account";
import type { MeResponse } from "../../shared/auth";
import type {
  BanResult,
  NoteAdded,
  Ok,
  ProbationResult,
  RoleResult,
  SessionsResult,
  StaffUserList,
  StaffUserPage,
  StaffUserSeen,
  SuspendResult,
  VerifyResult,
} from "../../shared/admin";

export const router = new Router({ jsonOnly: true });

router.get<AdminUsernameStatus>("/api/admin/users/:name/username", async (c) => {
  adminOnly(c, "users.rename");
  const target = await requireUser(c.params[0]!);
  return { ...(await usernameStatus(target)), held: await heldUsernames(target.id) };
});

router.post<{ username: string }>("/api/admin/users/:name/username", async (c) => {
  const actor = adminOnly(c, "users.rename");
  const target = await requireUser(c.params[0]!);
  if (target.id !== actor.id && (await configAdminIds()).includes(target.id)) {
    bad("configuredAdmin", { username: target.username });
  }
  const updated = await changeUsername(target.id, actor, c.body.username, false, true, note(c));
  listeningProfileChanged(target.id);
  return { username: updated.username };
});

router.post<Ok>("/api/admin/users/:name/username/release", async (c) => {
  const actor = adminOnly(c, "users.rename");
  const target = await requireUser(c.params[0]!);
  await manageUsernames(target.id, actor, "release", note(c));
  return { ok: true };
});

router.post<Ok>("/api/admin/users/:name/username/cooldown", async (c) => {
  const actor = adminOnly(c, "users.rename");
  const target = await requireUser(c.params[0]!);
  await manageUsernames(target.id, actor, "cooldown", note(c));
  return { ok: true };
});

const placeholder = (u: { email: string }) => u.email.endsWith(".invalid");
const unconfirmed = (u: { email: string; emailVerifiedAt: number | null }) => !u.emailVerifiedAt && !placeholder(u);

const FILTERS = [
  "all",
  "staff",
  "admins",
  "moderators",
  "suspended",
  "banned",
  "reported",
  "unconfirmed",
  "probation",
] as const;
const SORTS = ["username", "registered", "scrobbles", "reports", "login"] as const;
const ROLES = ["user", "moderator", "admin"] as const;

const userAction = (
  action: string,
  t: { id: number; username: string },
  note: string,
  data?: Record<string, unknown>
) => ({
  action,
  targetType: "user",
  targetId: t.id,
  label: t.username,
  subjectId: t.id,
  note,
  ...(data ? { data } : {}),
});

router.post<MeResponse>("/api/admin/users/:name/impersonate", async (c) => {
  const actor = adminOnly(c, "users.impersonate");
  const target = await requireUser(c.params[0]!);
  await canAct(actor, target, "impersonate");
  if (target.banned) bad("cantActBannedAccount");
  const user = await me(target, actor);
  await audit(actor, userAction("user.impersonate", target, note(c)));
  c.headers.append("Set-Cookie", actAsCookie(target.id));
  return { user };
});

router.get<StaffUserList>("/api/admin/users", async (c) => {
  const me = staff(c, "users.read");
  const pg = paging(c.q);
  const term = (c.q.get("q") || "").trim();
  const admin = me.access ? me.access.owner || me.access.permissions.includes("users.private.read") : isAdmin(me);
  const { rows, total } = await repo.listUsers({
    filter: oneOf(c.q.get("filter"), FILTERS) ?? "all",
    sort: oneOf(c.q.get("sort"), SORTS) ?? "registered",
    ascending: c.q.get("dir") === "asc",
    pattern: term ? like(norm(term)) : null,
    searchEmail: admin,
    limit: pg.limit,
    offset: pg.offset,
  });
  const items = rows.map((u) => ({
    ...userAppearance(u),
    id: u.id,
    username: u.username,
    realname: u.realname,
    image: u.imageId,
    email: u.email ?? undefined,
    registeredAt: u.registeredAt,
    role: roleOf(u),
    suspended: u.suspended,
    banned: u.banned,
    unconfirmed: u.unconfirmed,
    probation: u.probation,
    scrobbles: u.scrobbles,
    openReports: u.openReports,
    lastLogin: u.lastLogin,
    links: u.links,
  }));
  return { items, total, ...pg };
});

const seenOf = (u: User): StaffUserSeen | null =>
  u.seenCountry && u.seenAt ? { country: u.seenCountry, region: u.seenRegion, at: u.seenAt } : null;

router.get<StaffUserPage>("/api/admin/users/:name", async (c) => {
  const me = staff(c, "users.read");
  let u = await requireUser(c.params[0]!);
  if (me.access) {
    const { accessFor } = await import("../access/service");
    u = { ...u, access: await accessFor(u.id) };
  }
  const id = u.id;
  const admin = me.access ? me.access.owner || me.access.permissions.includes("users.private.read") : isAdmin(me);
  const [
    configuredAdmins,
    summary,
    ips,
    lastScrobble,
    reportsAgainst,
    reportsBy,
    recentShouts,
    history,
    dm,
    trust,
    notes,
  ] = await Promise.all([
    configAdminIds(),
    repo.userSummary(id),
    admin ? ipsOf(id) : undefined,
    repo.lastScrobbleOf(id),
    repo.reportsAgainst(u),
    repo.reportsBy(id),
    repo.recentShouts(id, 5).then(async (shouts) => {
      const pages = await pagesOf(shouts.map((s) => ({ type: s.targetType, id: s.targetId })));
      return shouts.map((s) => ({
        id: s.id,
        body: s.body,
        createdAt: s.createdAt,
        where: pages.get(`${s.targetType}:${s.targetId}`) ?? null,
      }));
    }),
    repo.userHistory(id, 50),
    repo.dmActivity(u, now()),
    standing(u),
    repo.notesOn(id),
  ]);
  return {
    user: {
      ...userAppearance(u),
      id,
      username: u.username,
      realname: u.realname,
      email: admin ? u.email : undefined,
      country: u.country,
      about: u.about,
      image: u.imageId,
      registeredAt: u.registeredAt,
      role: roleOf(u),
      suspended: u.suspended,
      banned: u.banned,
      bannedAt: u.bannedAt,
      banReason: u.banReason,
      hideRecent: u.hideRecent,
      emailVerifiedAt: u.emailVerifiedAt,
      placeholder: placeholder(u),
      unconfirmed: unconfirmed(u),
      configAdmin: configuredAdmins.includes(id),
      self: id === me.id,
    },
    ...summary,
    seen: admin ? seenOf(u) : undefined,
    ips,
    lastScrobble,
    reportsAgainst,
    reportsBy,
    recentShouts,
    history,
    dm,
    trust,
    notes,
  };
});

router.post<SuspendResult>("/api/admin/users/:name/suspend", async (c) => {
  const me = staff(c, "users.suspend");
  const t = await requireUser(c.params[0]!);
  const suspended = c.body.suspended !== false;
  if (suspended) await canAct(me, t, "suspend");
  else if (t.id === me.id) bad("cantChangeOwnSuspension");
  await repo.setSuspended(t.id, suspended);
  await audit(me, userAction(suspended ? "user.suspend" : "user.unsuspend", t, note(c)));
  return { suspended };
});

router.post<BanResult>("/api/admin/users/:name/ban", async (c) => {
  const me = adminOnly(c, "users.ban");
  const t = await requireUser(c.params[0]!);
  const banned = c.body.banned !== false;
  if (banned) await canAct(me, t, "ban");
  else if (t.id === me.id) bad("cantChangeOwnBan");
  await repo.setBanned(me, t.id, banned, note(c), userAction(banned ? "user.ban" : "user.unban", t, note(c)));
  listeningProfileChanged(t.id);
  // live sockets close now, not at the next session sweep
  if (banned) disconnect(t.id);
  return { banned };
});

router.post<ProbationResult>("/api/admin/users/:name/probation", async (c) => {
  const me = staff(c, "users.probation");
  const t = await requireUser(c.params[0]!);
  const probation = c.body.probation !== false;
  if (isStaff(t)) bad("staffNeverProbation");
  await setProbation(t, probation, me);
  await audit(me, userAction(probation ? "user.probation" : "user.release", t, note(c)));
  return { probation };
});

router.post<RoleResult>("/api/admin/users/:name/role", async (c) => {
  const me = adminOnly(c, "access.manage");
  if (me.access) bad("protectedAccess");
  const t = await requireUser(c.params[0]!);
  const role = oneOf(String(c.body.role), ROLES) ?? bad("unknownRole");
  await canAct(me, t, "role");
  if (t.banned) bad("liftBanBeforeGivingAccount");
  const was = roleOf(t);
  if (was === role) return { role };
  const changed = await changeRole(t.id, was, role, (tx) =>
    auditTx(tx, me, userAction("user.role", t, note(c), { from: was, to: role }))
  );
  if (!changed) bad("thatsLastAdminPromoteSomeone");
  return { role };
});

router.post<VerifyResult>("/api/admin/users/:name/verify", async (c) => {
  const me = adminOnly(c, "users.verify");
  const t = await requireUser(c.params[0]!);
  if (t.emailVerifiedAt) return { verifiedAt: t.emailVerifiedAt };
  if (placeholder(t)) bad("placeholderAddressCantConfirm");
  const at = now();
  await repo.setVerified(t.id, at);
  await audit(me, userAction("user.verify", t, note(c)));
  return { verifiedAt: at };
});

router.post<SessionsResult>("/api/admin/users/:name/sessions", async (c) => {
  const me = adminOnly(c, "users.sessions");
  const t = await requireUser(c.params[0]!);
  await canAct(me, t, "sessions");
  const revoked = await repo.revokeSessions(t.id);
  await audit(me, userAction("user.sessions", t, note(c), { revoked }));
  disconnect(t.id);
  return { revoked };
});

router.post<Ok>("/api/admin/users/:name/delete", async (c) => {
  const me = adminOnly(c, "users.delete");
  const t = await requireUser(c.params[0]!);
  await canAct(me, t, "delete");
  if (String(c.body.confirm ?? "") !== t.username) bad("typeUsernameToConfirm", { username: t.username });
  const stats = await repo.contentCounts(t.id);
  await repo.deleteAccount(me, t, userAction("user.delete", t, note(c), stats));
  jellyfin.forgetToken(t.id);
  disconnect(t.id);
  return { ok: true };
});

router.post<NoteAdded>("/api/admin/users/:name/notes", async (c) => {
  const me = staff(c, "notes.manage");
  const t = await requireUser(c.params[0]!);
  const body = String(c.body.body ?? "")
    .trim()
    .slice(0, 2000);
  if (!body) bad("writeNoteFirst");
  const id = await repo.addNote(t.id, me.id, body);
  await audit(me, userAction("note.add", t, body.slice(0, 200)));
  return { id };
});

router.delete<Ok>("/api/admin/notes/:id", async (c) => {
  const me = staff(c, "notes.manage");
  const n = (await repo.findNote(Number(c.params[0]))) ?? missing("noteNotFound");
  if (!me.access && n.authorId !== me.id && !isAdmin(me)) fail(403, "onlyNotesAuthorAdminDelete");
  await repo.deleteNote(n.id);
  await audit(me, userAction("note.delete", { id: n.userId, username: n.username }, n.body.slice(0, 200)));
  return { ok: true };
});
import { userAppearance } from "../users/appearance";

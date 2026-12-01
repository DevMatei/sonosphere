import * as Sentry from "@sentry/bun";
import { allows } from "../../shared/access";
import { fail, HttpError } from "../http";
import { tr } from "../i18n";
import type { Locale } from "../../shared/i18n/core";
import { push, pushMany } from "../realtime";
import { blockedAmong, blockedEither, findById, findByIds, type User } from "../users/repo";
import { inParallel, now } from "../util";
import { mailMessage } from "../notifications/email";
import { notify } from "../notifications/repo";
import {
  announceRemoved,
  announceMute,
  canPost,
  checkUnsend,
  DM,
  dmCounts,
  dmCountsFor,
  dmLimits,
  gate,
  messageShape as directShape,
  opening,
  sentSinceTx,
  tidy,
} from "./service";
import { onProbation, PROBATION } from "../trust/service";
import * as repo from "./groups.repo";
import { messageContext, searchPage } from "./search";
import { checkReaction, toggle } from "./reactions";
import { atomically, connection, followersAmong, lockSender, seenUpTo } from "./repo";
import type { Group, GroupMessage, Member } from "./groups.repo";
import type {
  DmDone,
  DmEvent,
  DmGroup,
  DmGroupCandidates,
  DmGroupMessage,
  DmGroupPage,
  DmGroupSent,
  DmMute,
  DmReacted,
  DmReaction,
  DmUnsent,
  DmUser,
} from "../../shared/dm";

const GROUP = {
  MAX_MEMBERS: 10,
  TITLE_LENGTH: 80,
  NEW_PER_DAY: 10,
};

const MAIL_CONCURRENCY = 4;

const notFound = (): never => fail(404, "conversationNotFound");

async function mine(id: unknown, userId: number): Promise<{ group: Group; member: Member }> {
  return (await repo.groupFor(Number(id) || 0, userId)) ?? notFound();
}

async function owned(id: unknown, me: User): Promise<Group> {
  const { group } = await mine(id, me.id);
  if (group.ownerId !== me.id) fail(403, "onlyGroupsOwnerDo");
  canPost(me);
  return group;
}

function cleanTitle(input: unknown): string {
  const title = tidy(input).replace(/\s+/g, " ");
  if (title.length > GROUP.TITLE_LENGTH) fail(400, "groupNameTooLong", { max: GROUP.TITLE_LENGTH });
  return title;
}

// Only people the adder already has an accepted conversation with, who could still be messaged directly,
// and who haven't blocked (or been blocked by) anyone already in the group.
async function checkAddable(me: User, target: User | null, others: number[]): Promise<User> {
  if (!target) return fail(404, "userNotFound");
  const refuse = () => fail(403, "cantAddUser", { username: target.username });
  try {
    await gate(me, target);
  } catch (e) {
    if (e instanceof HttpError) refuse();
    throw e;
  }
  if (!(await repo.hasActiveThread(me.id, target.id))) {
    fail(403, "onlyAddPeopleAlreadyConversation");
  }
  for (const id of others) {
    if (id !== target.id && (await blockedEither(id, target.id))) refuse();
  }
  return target;
}

const messageShape = (m: GroupMessage, reactions: DmReaction[] = []): DmGroupMessage => ({
  ...directShape(m, reactions),
  name: m.name,
  event: m.event,
});

type Profile = Awaited<ReturnType<typeof repo.membersOf>>[number];
const publicProfile = ({ groupId: _, unread: __, clearedId: ___, muted: ____, ...person }: Profile): DmUser => person;

async function shapeAll(groups: Group[], userId: number): Promise<DmGroup[]> {
  if (!groups.length) return [];
  const ids = groups.map((g) => g.id);
  const [members, lasts] = await Promise.all([
    repo.membersOf(ids),
    repo.lastMessages(ids, userId).then(async (rows) => {
      const blocked = await blockedAmong([userId], [...new Set(rows.map((m) => m.senderId))]);
      return rows.filter((m) => m.event || !blocked.has(m.senderId));
    }),
  ]);
  const lastById = new Map(lasts.map((m) => [m.groupId, m]));
  return groups.map((group) => {
    const last = lastById.get(group.id);
    const profiles = members.filter((m) => m.groupId === group.id);
    const viewer = profiles.find((m) => m.id === userId);
    return {
      id: group.id,
      title: group.title,
      owner: group.ownerId,
      members: profiles.map(publicProfile),
      last: last ? messageShape(last) : null,
      at: group.lastAt,
      unread: viewer?.unread ?? 0,
      muted: viewer?.muted ?? false,
    };
  });
}

const shapeFor = async (groupId: number, userId: number): Promise<DmGroup> => {
  const { group } = await mine(groupId, userId);
  return (await shapeAll([group], userId))[0]!;
};

// Blocks made after both joined still count: the pair stop hearing from each other in the group.
async function audience(groupId: number, userId: number): Promise<number[]> {
  const ids = await repo.memberIds(groupId);
  const blocked = await blockedAmong([userId], ids);
  return ids.filter((id) => !blocked.has(id));
}

async function announce(groupId: number, messageId: number, gone: number[] = []) {
  const [row, profiles, group] = await Promise.all([
    repo.messageById(messageId),
    repo.membersOf([groupId]),
    repo.findGroup(groupId),
  ]);
  if (!row || !group) {
    const counts = await dmCountsFor(gone);
    for (const uid of gone) push(uid, { t: "dm-group-gone", groupId, counts: counts.get(uid)! });
    return notFound();
  }
  const message = messageShape(row);
  const members = profiles.map(publicProfile);
  const recipients = profiles
    .filter((member) => member.id !== message.from && member.clearedId < messageId)
    .map(({ id, unread, muted }) => ({ id, unread, muted }));
  const blocked = message.event
    ? new Set<number>()
    : await blockedAmong(
        [message.from],
        recipients.map((r) => r.id)
      );
  const to = recipients.filter(({ id }) => !blocked.has(id));
  const from = members.find((person) => person.id === message.from);
  const counts = await dmCountsFor([...gone, ...to.map((r) => r.id)]);
  for (const uid of gone) push(uid, { t: "dm-group-gone", groupId, counts: counts.get(uid)! });
  for (const { id, unread, muted } of to) {
    const event: DmEvent = { t: "dm-group", groupId, message, unread, muted, counts: counts.get(id)! };
    if (message.event) event.group = { id: groupId, title: group.title, owner: group.ownerId, members };
    else if (from && !muted) {
      const name =
        group.title ||
        members
          .filter((m) => m.id !== id)
          .map((m) => m.username)
          .join(", ");
      event.toast = { from, name };
    }
    push(id, event);
  }
  return { message, to, goneCounts: gone.map((uid) => counts.get(uid)!) };
}

async function announced(me: User, groupId: number, messageId: number, gone: number[] = []): Promise<DmGroupSent> {
  const [announcement, group] = await Promise.all([announce(groupId, messageId, gone), shapeFor(groupId, me.id)]);
  return { group, message: announcement.message };
}

export async function list(me: User, before: number, limit: number): Promise<DmGroup[]> {
  return shapeAll(
    (await repo.listGroups(me.id, before, limit)).map((r) => r.group),
    me.id
  );
}

export async function candidates(me: User, groupId: unknown): Promise<DmGroupCandidates> {
  const inGroup = groupId ? await repo.memberIds((await mine(groupId, me.id)).group.id) : [];
  const users = me.suspended || me.dmMuted ? [] : await repo.contacts(me.id, inGroup, allows(me, "staff.access"));
  return { users, size: GROUP.MAX_MEMBERS };
}

export async function create(me: User, rawTitle: unknown, rawIds: unknown): Promise<DmGroupSent> {
  canPost(me);
  const title = cleanTitle(rawTitle);
  const ids = [...new Set(Array.isArray(rawIds) ? rawIds.map(Number) : [])].filter((id) => id !== me.id);
  if (ids.length < 2) fail(400, "pickLeastTwoPeopleGroup");
  if (ids.length + 1 > GROUP.MAX_MEMBERS) fail(400, "groupTooBig", { max: GROUP.MAX_MEMBERS });
  const found = new Map((await findByIds(ids)).map((u) => [u.id, u]));
  const [blocked, following, active, pairs] = await Promise.all([
    blockedAmong([me.id], ids),
    followersAmong(ids, me.id),
    repo.activeThreadPeers(me.id, ids),
    repo.blockedPairs(ids),
  ]);
  const people: User[] = [];
  for (const id of ids) {
    const target = found.get(id);
    if (!target) return fail(404, "userNotFound");
    const refuse = () => fail(403, "cantAddUser", { username: target.username });
    try {
      opening(me, target, blocked.has(id), following.has(id));
    } catch (e) {
      if (e instanceof HttpError) refuse();
      throw e;
    }
    if (!active.has(id)) fail(403, "onlyAddPeopleAlreadyConversation");
    for (const p of people) {
      if (pairs.has(`${Math.min(p.id, id)}:${Math.max(p.id, id)}`)) refuse();
    }
    people.push(target);
  }
  const newGroups = (await onProbation(me)) ? PROBATION.NEW_GROUPS_PER_DAY : GROUP.NEW_PER_DAY;
  const { groupId, id } = await atomically(async (tx) => {
    const t = now();
    if (!allows(me, "staff.access") && (await repo.createdSinceTx(tx, me.id, t - 86400)) >= newGroups) {
      fail(429, "youveStartedLotGroupsToday");
    }
    const group = await repo.createTx(tx, me.id, title, t);
    await repo.addMembersTx(
      tx,
      group.id,
      people.map((p) => p.id),
      t,
      GROUP.MAX_MEMBERS
    );
    const names = people.map((p) => p.username).join(", ");
    const line = `${me.username} started the group with ${names}`;
    return { groupId: group.id, id: await repo.addMessageTx(tx, group.id, me.id, line, "created", t) };
  });
  return announced(me, groupId, id);
}

export async function sharesLink(me: User, groupId: unknown, url: string): Promise<boolean> {
  const { group, member } = await mine(groupId, me.id);
  const senders = await repo.mentionedBy(group.id, member.clearedId, url);
  const blocked = await blockedAmong([me.id], senders);
  return senders.some((id) => !blocked.has(id));
}

export async function search(me: User, groupId: unknown, query: string, before: number) {
  const { group, member } = await mine(groupId, me.id);
  return searchPage(query, (pattern, limit) => repo.searchMessages(group.id, member, before, pattern, limit));
}

async function visibleMessages<M extends { senderId: number; event: string | null }>(userId: number, rows: M[]) {
  const blocked = await blockedAmong([userId], [...new Set(rows.map((m) => m.senderId))]);
  return rows.filter((m) => m.event || !blocked.has(m.senderId));
}

export async function context(me: User, groupId: unknown, anchor: number) {
  const { group, member } = await mine(groupId, me.id);
  const result = await messageContext(
    anchor,
    (...args) => repo.messagesBetween(group.id, ...args),
    member.clearedId,
    (rows) => visibleMessages(me.id, rows)
  );
  return { ...result, messages: result.messages.map((m) => messageShape(m, m.reactions)) };
}

export async function page(locale: Locale, me: User, groupId: unknown, before: number): Promise<DmGroupPage> {
  const { group, member } = await mine(groupId, me.id);
  const messages = repo.messagesBetween(group.id, member.clearedId, before, 51).then(async (rows) => {
    const shown = await visibleMessages(me.id, rows.slice(0, 50).reverse());
    return { shown, more: rows.length > 50 };
  });
  const [[summary], { shown, more }] = await Promise.all([shapeAll([group], me.id), messages]);
  let why = "";
  if (me.suspended) why = tr(locale, "errors.suspendedFromPostingNotice");
  else if (me.dmMuted) why = tr(locale, "errors.messagingOffNotice");
  return {
    group: summary!,
    messages: shown.map((m) => messageShape(m, m.reactions)),
    more,
    can: !why,
    why,
    max: DM.MAX_LENGTH,
    unsendFor: DM.UNSEND_WINDOW,
    size: GROUP.MAX_MEMBERS,
  };
}

export async function send(me: User, groupId: unknown, rawBody: unknown): Promise<DmGroupSent> {
  const { group } = await mine(groupId, me.id);
  canPost(me);
  const body = tidy(rawBody);
  if (!body) fail(400, "writeMessageFirst");
  if (body.length > DM.MAX_LENGTH) fail(400, "messageTooLong", { max: DM.MAX_LENGTH });
  const lim = await dmLimits(me);
  const id = await atomically(async (tx) => {
    await lockSender(tx, me.id);
    if (!(await repo.lockTx(tx, group.id)) || !(await repo.isMemberTx(tx, group.id, me.id))) notFound();
    const t = now();
    if ((await sentSinceTx(tx, me.id, t - 60)) >= lim.perMinute) fail(429, "youreSendingMessagesTooQuickly");
    if ((await sentSinceTx(tx, me.id, t - 86400)) >= lim.perDay) fail(429, "youveReachedTodaysMessageLimit");
    return repo.addMessageTx(tx, group.id, me.id, body, null, t);
  });
  const [{ message, to }, summary] = await Promise.all([announce(group.id, id), shapeFor(group.id, me.id)]);
  const recipients = to.filter((r) => r.id !== me.id).map((r) => r.id);
  void inParallel(
    MAIL_CONCURRENCY,
    recipients.map((userId) => () => notify(userId, "message", me.id, { link: `/messages/g/${group.id}` }))
  ).catch((error) => Sentry.captureException(error, { extra: { groupId: group.id, messageId: id } }));
  void findByIds(to.filter((r) => r.id !== me.id && !r.muted).map((r) => r.id))
    .then((people) =>
      inParallel(
        MAIL_CONCURRENCY,
        people.map((person) => () => mailMessage(person, me.username, `g${group.id}`, false, body))
      )
    )
    .catch((error) => Sentry.captureException(error, { extra: { groupId: group.id, messageId: id } }));
  return { group: summary, message };
}

export async function read(me: User, groupId: unknown, upTo: unknown): Promise<DmDone> {
  const { group, member } = await mine(groupId, me.id);
  const top = Math.min(seenUpTo(upTo), await repo.topMessageId(group.id));
  const read = await repo.markRead(group.id, me.id, top);
  const counts = await dmCounts(me.id);
  if (read !== null && read > member.readId) {
    push(me.id, { t: "dm-counts", counts });
  }
  return { ok: true, counts };
}

export async function mute(me: User, groupId: unknown, muted: unknown): Promise<DmMute> {
  if (typeof muted !== "boolean") return fail(400, "invalidBoolean");
  const id = Number(groupId);
  if (!Number.isSafeInteger(id) || id <= 0 || id >= 2 ** 31) return notFound();
  if (!(await repo.setMuted(id, me.id, muted))) return notFound();
  return announceMute(me.id, "group", id, muted);
}

export async function rename(me: User, groupId: unknown, rawTitle: unknown): Promise<DmGroupSent> {
  const group = await owned(groupId, me);
  const title = cleanTitle(rawTitle);
  if (title === group.title) fail(400, "thatsAlreadyGroupsName");
  const line = title ? `${me.username} named the group "${title}"` : `${me.username} removed the group's name`;
  const id = await atomically(async (tx) => {
    await repo.updateTx(tx, group.id, { title });
    return repo.addMessageTx(tx, group.id, me.id, line, "title", now());
  });
  return announced(me, group.id, id);
}

export async function addMember(me: User, groupId: unknown, userId: unknown): Promise<DmGroupSent> {
  const group = await owned(groupId, me);
  const inGroup = await repo.memberIds(group.id);
  const target = await checkAddable(me, await findById(Number(userId) || 0), inGroup);
  if (inGroup.includes(target.id)) fail(400, "alreadyInGroup", { username: target.username });
  const id = await atomically(async (tx) => {
    const t = now();
    await repo.addMemberTx(tx, group.id, target.id, t, GROUP.MAX_MEMBERS);
    return repo.addMessageTx(tx, group.id, me.id, `${me.username} added ${target.username}`, "added", t);
  });
  return announced(me, group.id, id);
}

async function memberOf(groupId: number, userId: unknown): Promise<User> {
  const target = await findById(Number(userId) || 0);
  if (!target || !(await repo.groupFor(groupId, target.id))) return fail(404, "personIsntGroup");
  return target;
}

export async function removeMember(me: User, groupId: unknown, userId: unknown): Promise<DmGroupSent> {
  const group = await owned(groupId, me);
  const target = await memberOf(group.id, userId);
  if (target.id === me.id) fail(400, "leaveGroupInstead");
  const id = await atomically(async (tx) => {
    await repo.removeMemberTx(tx, group.id, target.id);
    return repo.addMessageTx(tx, group.id, me.id, `${me.username} removed ${target.username}`, "removed", now());
  });
  return announced(me, group.id, id, [target.id]);
}

export async function makeOwner(me: User, groupId: unknown, userId: unknown): Promise<DmGroupSent> {
  const group = await owned(groupId, me);
  const target = await memberOf(group.id, userId);
  if (target.id === me.id) fail(400, "youreAlreadyOwner");
  const id = await atomically(async (tx) => {
    await repo.updateTx(tx, group.id, { ownerId: target.id });
    return repo.addMessageTx(tx, group.id, me.id, `${me.username} made ${target.username} the owner`, "owner", now());
  });
  return announced(me, group.id, id);
}

// An owner who leaves hands the group to whoever has been in it longest; the last person out deletes it.
export async function leave(me: User, groupId: unknown): Promise<DmDone> {
  const { group } = await mine(groupId, me.id);
  const id = await atomically(async (tx) => {
    if (!(await repo.lockTx(tx, group.id))) return null;
    await repo.removeMemberTx(tx, group.id, me.id);
    const next = await repo.longestMemberTx(tx, group.id);
    if (next === null) {
      await repo.dropTx(tx, group.id);
      return null;
    }
    let line = `${me.username} left the group`;
    if (group.ownerId === me.id) {
      await repo.updateTx(tx, group.id, { ownerId: next.id });
      line += `, so ${next.username} is now the owner`;
    }
    return repo.addMessageTx(tx, group.id, me.id, line, "left", now());
  });
  if (id !== null) {
    const { goneCounts } = await announce(group.id, id, [me.id]);
    return { ok: true, counts: goneCounts[0]! };
  }
  const counts = await dmCounts(me.id);
  push(me.id, { t: "dm-group-gone", groupId: group.id, counts });
  return { ok: true, counts };
}

export async function unsend(me: User, messageId: unknown): Promise<DmUnsent> {
  const m = (await repo.ownMessage(Number(messageId) || 0, me.id)) ?? fail(404, "messageNotFound");
  await mine(m.groupId, me.id);
  checkUnsend(m);
  await announceRemoved([await repo.softDeleteTx(connection, m.id, me.id, now())]);
  return { ok: true };
}

export async function react(me: User, messageId: unknown, emoji: unknown): Promise<DmReacted> {
  const m = (await repo.findMessage(Number(messageId) || 0)) ?? fail(404, "messageNotFound");
  const { member } = await mine(m.groupId, me.id);
  if (m.id <= member.clearedId) fail(404, "messageNotFound");
  canPost(me);
  if (m.deletedAt) fail(403, "cantReactMessage");
  const reactions = await toggle("group", m.id, me.id, await checkReaction(me.id, emoji));
  pushMany(await audience(m.groupId, me.id), { t: "dm-group-react", groupId: m.groupId, id: m.id, reactions });
  return { reactions };
}

export async function relayGroupTyping(userId: number, groupId: number): Promise<void> {
  const found = await repo.groupFor(groupId, userId);
  const me = await findById(userId);
  if (!found || !me) return;
  const ids = await audience(groupId, userId);
  pushMany(
    ids.filter((uid) => uid !== userId),
    { t: "dm-group-typing", groupId, name: me.username }
  );
}

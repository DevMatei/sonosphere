import { missing, Router } from "../http";
import { need } from "../guards";
import { SECURE } from "../auth/session";
import { SITE_URL } from "../mail";
import { findByName, publicUser } from "../users/repo";
import { now } from "../util";
import { logger } from "../../shared/log";
import * as repo from "./repo";
import { INVITE_KEEP, makeInviteToken, readInviteToken } from "./token";
import type { InviteBoard, InviteFrom, InviteMine } from "../../shared/invites";

export const router = new Router();

const log = logger("invites");

const COOKIE = "invite";
const cookie = (value: string, maxAge: number) =>
  `${COOKIE}=${value}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${SECURE}`;
const inviteCookie = (req: Request) => /(?:^|;\s*)invite=([^;]+)/.exec(req.headers.get("cookie") || "")?.[1];

function readCookieToken(raw: string) {
  let value = raw;
  try {
    value = decodeURIComponent(raw);
  } catch (e) {
    log.debug("could not decode invite cookie", { error: e });
  }
  return readInviteToken(value);
}

export const inviteLink = (username: string) => `${SITE_URL}/invite/${encodeURIComponent(username)}`;

router.get<InviteBoard>("/api/invites", async (c) => {
  const items = await repo.leaders(50);
  const mine = c.user ? { link: inviteLink(c.user.username), invited: await repo.inviteCount(c.user.id) } : null;
  return { items, mine };
});

router.get<InviteMine>("/api/invites/mine", async (c) => {
  const u = need(c);
  return { link: inviteLink(u.username), invited: await repo.inviteCount(u.id) };
});

router.get<InviteFrom>("/api/invites/:name", async (c) => {
  const u = await findByName(c.params[0]!);
  if (!u || u.banned) return missing("userNotFound");
  if (!c.user) {
    const raw = inviteCookie(c.req);
    const existing = raw && readCookieToken(raw);
    const reusable = existing && existing.inviterId === u.id && (await repo.hasToken(existing.hash, u.id));
    if (!reusable) {
      const token = makeInviteToken(u.id);
      await repo.saveToken(token.hash, u.id, token.expiresAt);
      c.headers.append("Set-Cookie", cookie(token.token, INVITE_KEEP));
    }
  }
  return { inviter: publicUser(u) };
});

// Called once an account exists, from every way of signing up.
export async function creditInvite(c: { req: Request; headers: Headers }, userId: number) {
  const raw = inviteCookie(c.req);
  if (!raw) return;
  c.headers.append("Set-Cookie", cookie("", 0));
  const token = readCookieToken(raw);
  if (token) await repo.consumeToken(token.hash, token.inviterId, userId, now());
}

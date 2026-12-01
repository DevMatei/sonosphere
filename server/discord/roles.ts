// Members of the Sonosphere Discord get a role for linking their account, and one for how many people they invited.
import { exclusive } from "../kv";
import { inviteCount, inviteCounts } from "../invites/repo";
import * as repo from "./repo";
import { API, GUILD_ID, TOKEN } from "./service";
import { INVITE_TIERS, LINKED_ROLE, tierFor } from "../../shared/invites";
import { inParallel } from "../util";

type Member = { user: { id: string; bot?: boolean }; roles: string[] };

async function call(method: string, path: string, body?: unknown, allowMissing = false): Promise<Response> {
  for (;;) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bot ${TOKEN}`, ...(body !== undefined && { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status !== 429) {
      if (!res.ok && !(allowMissing && res.status === 404))
        throw new Error(`Discord ${method} ${path.split("?")[0]} answered ${res.status}`);
      return res;
    }
    const { retry_after } = (await res.json()) as { retry_after: number };
    await Bun.sleep(Math.ceil(retry_after * 1000));
  }
}

// Roles are kept by id, so staff can rename or recolour them in Discord; a deleted one is made again.
async function ensureRoles(): Promise<repo.RoleIds & { beta?: string }> {
  const roles = (await (await call("GET", `/guilds/${GUILD_ID}/roles`)).json()) as { id: string; name: string }[];
  const existing = new Set(roles.map((r) => r.id));
  const stored = await repo.roleIds();
  const make = async (id: string | undefined, { role: name, color }: { role: string; color: string }) => {
    if (id && existing.has(id)) return id;
    const res = await call("POST", `/guilds/${GUILD_ID}/roles`, {
      name,
      color: parseInt(color.slice(1), 16),
      mentionable: false,
    });
    return ((await res.json()) as { id: string }).id;
  };
  // New roles land at the bottom, so making the top tier first leaves the tiers stacked above the linked role.
  const tiers: string[] = [];
  for (let i = INVITE_TIERS.length - 1; i >= 0; i--) {
    tiers[i] = await make(stored?.tiers[i], INVITE_TIERS[i]!);
  }
  const ids = { linked: await make(stored?.linked, LINKED_ROLE), tiers };
  if (JSON.stringify(ids) !== JSON.stringify(stored)) await repo.saveRoleIds(ids);
  return { ...ids, beta: roles.find((r) => r.name.toLowerCase() === "beta")?.id };
}

async function members(): Promise<Member[]> {
  const all: Member[] = [];
  let after = "0";
  for (;;) {
    const page = (await (
      await call("GET", `/guilds/${GUILD_ID}/members?limit=1000&after=${after}`)
    ).json()) as Member[];
    all.push(...page);
    if (page.length < 1000) return all;
    after = page[page.length - 1]!.user.id;
  }
}

const CONCURRENCY = 4;
type ManagedRoles = repo.RoleIds & { beta?: string };

function wantedRoles(member: Member, ids: ManagedRoles, linked: boolean, tier: number): string[] | null {
  const desired = new Set<string>();
  if (linked) desired.add(ids.linked);
  if (tier >= 0) desired.add(ids.tiers[tier]!);
  // Staff also give out beta access by hand.
  if (ids.beta && INVITE_TIERS[tier]?.earlyAccess) desired.add(ids.beta);
  const next = new Set(member.roles);
  for (const role of [ids.linked, ...ids.tiers]) if (!desired.has(role)) next.delete(role);
  for (const role of desired) next.add(role);
  return next.size === member.roles.length && member.roles.every((role) => next.has(role)) ? null : [...next];
}

export async function syncMemberRole(discordId: string, userId: number): Promise<void> {
  if (!TOKEN) return;
  const ids = await repo.roleIds();
  if (!ids) return;
  const path = `/guilds/${GUILD_ID}/members/${encodeURIComponent(discordId)}`;
  const response = await call("GET", path, undefined, true);
  if (response.status === 404) return;
  const member = (await response.json()) as Member;
  if (member.user.bot) return;
  const tier = tierFor(await inviteCount(userId));
  let beta: string | undefined;
  if (INVITE_TIERS[tier]?.earlyAccess) {
    const roles = (await (await call("GET", `/guilds/${GUILD_ID}/roles`)).json()) as { id: string; name: string }[];
    beta = roles.find((role) => role.name.toLowerCase() === "beta")?.id;
  }
  const roles = wantedRoles(member, { ...ids, beta }, true, tier);
  if (roles) await call("PATCH", path, { roles });
}

export async function syncRoles() {
  if (!TOKEN) return;
  await exclusive("discord-roles", 5 * 60_000, async () => {
    const ids = await ensureRoles();
    const [linked, counts, everyone] = await Promise.all([repo.linkedAccounts(), inviteCounts(), members()]);
    const jobs: (() => Promise<unknown>)[] = [];
    for (const m of everyone) {
      if (m.user.bot) continue;
      const userId = linked.get(m.user.id);
      const tier = userId ? tierFor(counts.get(userId) ?? 0) : -1;
      const roleIds = wantedRoles(m, ids, !!userId, tier);
      if (!roleIds) continue;
      jobs.push(() => call("PATCH", `/guilds/${GUILD_ID}/members/${m.user.id}`, { roles: roleIds }));
    }
    await inParallel(CONCURRENCY, jobs);
  });
}

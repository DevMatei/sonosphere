// Members of the Sonosphere Discord get a role for linking their account, and one for how many people they invited.
import { exclusive } from "../kv";
import { inviteCount, inviteCounts } from "../invites/repo";
import * as repo from "./repo";
import { API, GUILD_ID, TOKEN } from "./service";
import { INVITE_TIERS, LINKED_ROLE, tierFor } from "../../shared/invites";
import { inParallel } from "../util";

type Member = { user: { id: string; bot?: boolean }; roles: string[] };

// Every route here uses the same guild, so the bucket hash alone identifies a shared limit.
const buckets = new Map<string, string>();
const cooldowns = new Map<string, number>();
let globalCooldown = 0;

async function call(method: string, path: string, body?: unknown, allowMissing = false): Promise<Response> {
  const route = `${method} ${path.split("?")[0]!.replace(/\/members\/[^/]+$/, "/members/:id")}`;
  for (;;) {
    const bucket = buckets.get(route) ?? route;
    const wait = Math.max(globalCooldown, cooldowns.get(route) ?? 0, cooldowns.get(bucket) ?? 0) - Date.now();
    if (wait > 0) {
      await Bun.sleep(wait);
      continue;
    }

    const res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bot ${TOKEN}`, ...(body !== undefined && { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const bucketId = res.headers.get("X-RateLimit-Bucket");
    if (bucketId) buckets.set(route, bucketId);
    const responseBucket = buckets.get(route) ?? route;
    if (res.headers.get("X-RateLimit-Remaining") === "0") {
      const resetAfter = Number(res.headers.get("X-RateLimit-Reset-After"));
      if (resetAfter > 0 && Number.isFinite(resetAfter)) {
        const resetAt = Date.now() + Math.ceil(resetAfter * 1000);
        cooldowns.set(responseBucket, Math.max(cooldowns.get(responseBucket) ?? 0, resetAt));
      }
    }
    if (res.status !== 429) {
      if (!res.ok && !(allowMissing && res.status === 404))
        throw new Error(`Discord ${method} ${path.split("?")[0]} answered ${res.status}`);
      return res;
    }
    const limit = (await res.json().catch(() => null)) as { retry_after?: number; global?: boolean } | null;
    const seconds = limit?.retry_after ?? Number(res.headers.get("Retry-After") ?? NaN);
    if (!Number.isFinite(seconds) || seconds < 0)
      throw new Error(`Discord ${route} answered 429 without a retry delay`);
    const retryAt = Date.now() + Math.ceil(seconds * 1000);
    if (limit?.global || res.headers.get("X-RateLimit-Global") === "true") {
      globalCooldown = Math.max(globalCooldown, retryAt);
    } else {
      cooldowns.set(responseBucket, Math.max(cooldowns.get(responseBucket) ?? 0, retryAt));
    }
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

async function* memberPages(): AsyncGenerator<Member[]> {
  let after = "0";
  for (;;) {
    const page = (await (
      await call("GET", `/guilds/${GUILD_ID}/members?limit=1000&after=${after}`)
    ).json()) as Member[];
    yield page;
    if (page.length < 1000) return;
    after = page[page.length - 1]!.user.id;
  }
}

const CONCURRENCY = 4;
type ManagedRoles = repo.RoleIds & { beta?: string };

function wantedRoles(member: Member, ids: ManagedRoles, managed: Set<string>, linked: boolean, tier: number) {
  const tierRole = ids.tiers[tier];
  if (!linked && !tierRole && !member.roles.some((role) => managed.has(role))) return null;

  const desired = new Set<string>();
  if (linked) desired.add(ids.linked);
  if (tierRole) desired.add(tierRole);
  // Staff also give out beta access by hand.
  if (ids.beta && INVITE_TIERS[tier]?.earlyAccess) desired.add(ids.beta);
  const missing = [...desired].filter((role) => !member.roles.includes(role));
  const obsolete = (role: string) => managed.has(role) && !desired.has(role);
  if (missing.length === 0 && !member.roles.some(obsolete)) return null;
  return [...member.roles.filter((role) => !obsolete(role)), ...missing];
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
  const roles = wantedRoles(member, { ...ids, beta }, new Set([ids.linked, ...ids.tiers]), true, tier);
  if (roles) await call("PATCH", path, { roles });
}

export async function syncRoles() {
  if (!TOKEN) return;
  await exclusive("discord-roles", 5 * 60_000, async () => {
    const [ids, linked, counts] = await Promise.all([ensureRoles(), repo.linkedAccounts(), inviteCounts()]);
    const managed = new Set([ids.linked, ...ids.tiers]);
    let failure: unknown;
    // Unlinked members can still hold managed roles from a previously linked account.
    for await (const page of memberPages()) {
      const jobs: (() => Promise<unknown>)[] = [];
      for (const member of page) {
        if (member.user.bot) continue;
        const userId = linked.get(member.user.id);
        const tier = userId ? tierFor(counts.get(userId) ?? 0) : -1;
        const roles = wantedRoles(member, ids, managed, !!userId, tier);
        if (!roles) continue;
        jobs.push(() => call("PATCH", `/guilds/${GUILD_ID}/members/${member.user.id}`, { roles }));
      }
      try {
        await inParallel(CONCURRENCY, jobs);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure) throw failure;
  });
}

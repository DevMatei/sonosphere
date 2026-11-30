import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { clean } from "../util";

const MAX_URL = 500;

export type ParsedServer = { ok: true; base: string; host: string } | { ok: false };
export type HostCheck = "ok" | "unreachable" | "private";
export type HostAddress = { address: string; family: 4 | 6 };
export type ResolvedHost = { state: HostCheck; addresses: HostAddress[] };

export function parseServerUrl(raw: unknown): ParsedServer {
  const input = clean(raw, MAX_URL);
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false };
  if (url.username || url.password || url.search || url.hash) return { ok: false };
  const path = url.pathname.replace(/\/+$/, "").replace(/\/rest(?:\/.*)?$/, "");
  return { ok: true, base: url.origin + path, host: url.hostname };
}

const RESOLVED_FOR = 60_000;
const UNRESOLVED_FOR = 10_000;
const RESOLVED_MAX = 500;
const resolvedHosts = new Map<string, { until: number; host: ResolvedHost }>();

async function lookupHost(bare: string): Promise<ResolvedHost> {
  let addresses: HostAddress[];
  const literal = isIP(bare);
  if (literal) {
    addresses = [{ address: bare, family: literal as 4 | 6 }];
  } else {
    try {
      addresses = (await lookup(bare, { all: true, verbatim: true })).map((a) => ({
        address: a.address,
        family: a.family as 4 | 6,
      }));
    } catch {
      return { state: "unreachable", addresses: [] };
    }
  }
  if (!addresses.length) return { state: "unreachable", addresses: [] };
  const metadata = addresses.some(
    (a) => a.address === "169.254.169.254" || a.address.toLowerCase() === "fd00:ec2::254"
  );
  if (metadata) return { state: "private", addresses };
  if (process.env.MUSIC_SERVER_ALLOW_PRIVATE === "1" || process.env.SUBSONIC_ALLOW_PRIVATE === "1")
    return { state: "ok", addresses };
  return { state: addresses.some((a) => isPrivateAddress(a.address)) ? "private" : "ok", addresses };
}

export async function resolveHost(host: string): Promise<ResolvedHost> {
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  const hit = resolvedHosts.get(bare);
  if (hit && hit.until > Date.now()) return hit.host;
  const resolved = await lookupHost(bare);
  if (!resolvedHosts.has(bare) && resolvedHosts.size >= RESOLVED_MAX) {
    const oldest = resolvedHosts.keys().next().value;
    if (oldest !== undefined) resolvedHosts.delete(oldest);
  }
  resolvedHosts.delete(bare);
  resolvedHosts.set(bare, {
    until: Date.now() + (resolved.state === "ok" ? RESOLVED_FOR : UNRESOLVED_FOR),
    host: resolved,
  });
  return resolved;
}

export async function checkHost(host: string): Promise<HostCheck> {
  return (await resolveHost(host)).state;
}

export function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const [a = 0, b = 0] = address.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (version === 6) {
    const value = address.toLowerCase();
    if (value === "::" || value === "::1") return true;
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
    if (mapped) return isPrivateAddress(mapped[1]!);
    const pair = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(value);
    if (pair) return isPrivateAddress(v4(pair[1]!, pair[2]!));
    // deprecated IPv4-compatible addresses, which some stacks still route to IPv4
    if (/^::[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(value)) return true;
    const six = /^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4})/.exec(value);
    if (six) return isPrivateAddress(v4(six[1]!, six[2]!));
    // unique local, link local, site local and multicast
    return value.startsWith("f");
  }
  return false;
}

function v4(high: string, low: string): string {
  const h = parseInt(high, 16);
  const l = parseInt(low, 16);
  return `${h >> 8}.${h & 255}.${l >> 8}.${l & 255}`;
}

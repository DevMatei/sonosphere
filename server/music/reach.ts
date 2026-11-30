import { fail } from "../http";
import { resolveHost, type ResolvedHost } from "./url";

export async function requireReachable(url: string): Promise<ResolvedHost> {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return fail(400, "invalidMusicServerUrl");
  }
  const resolved = await resolveHost(host);
  if (resolved.state === "private") return fail(400, "musicServerPrivateAddress");
  if (resolved.state === "unreachable") return fail(502, "musicServerUnreachable");
  return resolved;
}

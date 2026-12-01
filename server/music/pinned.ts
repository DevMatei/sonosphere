import { resolveHost, type ResolvedHost } from "./url";

type PinnedInit = RequestInit & { tls?: { serverName?: string }; proxy?: false; resolved?: ResolvedHost };

export class PinnedAddressError extends Error {
  constructor(public state: "private" | "unreachable") {
    super(state === "private" ? "Refusing a private music-server address" : "Music server could not be resolved");
  }
}

export async function pinnedFetch(
  input: string | URL,
  init: PinnedInit = {},
  resolve: typeof resolveHost = resolveHost
): Promise<Response> {
  const url = new URL(String(input));
  const { state, addresses } = init.resolved ?? (await resolve(url.hostname));
  if (state === "private") throw new PinnedAddressError("private");
  if (state === "unreachable" || !addresses.length) throw new PinnedAddressError("unreachable");

  let lastError: unknown;
  for (const address of addresses) {
    const target = new URL(url);
    target.hostname = address.family === 6 ? `[${address.address}]` : address.address;
    const headers = new Headers(init.headers);
    headers.set("Host", url.host);
    const request = {
      ...init,
      headers,
      redirect: init.redirect === "manual" ? "manual" : "error",
      proxy: false,
      tls: url.protocol === "https:" ? { serverName: url.hostname } : undefined,
    } as RequestInit;
    try {
      return await fetch(target.href, request);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

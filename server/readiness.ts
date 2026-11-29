import { rmSync } from "node:fs";

// Registered directly with Bun, outside authentication and user request budgets.
export async function readiness(checkDatabase: () => Promise<unknown>): Promise<Response> {
  try {
    await checkDatabase();
    return new Response("ready\n", { headers: { "Cache-Control": "no-store" } });
  } catch {
    return new Response("not ready\n", { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

export function serveReadinessSocket(path: string | undefined, checkReadiness: () => Promise<Response>) {
  if (!path) return;
  // Docker restarts keep the container filesystem, including sockets left by a forced stop.
  rmSync(path, { force: true });
  return Bun.serve({ unix: path, fetch: checkReadiness });
}

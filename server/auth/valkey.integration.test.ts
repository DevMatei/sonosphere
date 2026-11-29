import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const databaseUrl = process.env.AUTH_TEST_DATABASE_URL;
let endpoint: { stop(closeActiveConnections?: boolean): void } | undefined;
let pg: typeof import("../db/client").pg;
let handle: typeof import("./oauth/routes").router.handle;

describe.skipIf(!databaseUrl)("authentication with an unavailable Valkey", () => {
  beforeAll(async () => {
    const target = new URL(databaseUrl!);
    if (target.hostname !== "127.0.0.1" || target.pathname !== "/sonosphere_auth_test") {
      throw new Error("AUTH_TEST_DATABASE_URL must point to the disposable local sonosphere_auth_test database");
    }
    const listener = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open(socket) {
          socket.end();
        },
        data() {},
      },
    });
    endpoint = listener;
    Object.assign(process.env, {
      DATABASE_URL: databaseUrl!,
      MIGRATIONS: "",
      PREFLIGHT: "",
      VALKEY_URL: `redis://127.0.0.1:${listener.port}`,
      GOOGLE_CLIENT_ID: "fixture-client",
      GOOGLE_CLIENT_SECRET: "fixture-secret",
    });
    ({ pg } = await import("../db/client"));
    handle = (await import("./oauth/routes")).router.handle;
  }, 30_000);

  afterAll(async () => {
    endpoint?.stop(true);
    await pg?.end({ timeout: 5 });
  });

  test("OAuth refuses to issue state during an outage and still rate-limits requests", async () => {
    const start = () => handle(new Request("https://sonosphere.test/api/auth/oauth/google/start"));
    for (let attempt = 0; attempt < 30; attempt++) {
      const response = await start();
      expect(response.status).toBe(503);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(response.headers.get("Location")).toBeNull();
    }

    const limited = await start();
    expect(limited.status).toBe(429);
    expect(limited.headers.getSetCookie()).toEqual([]);
  }, 10_000);
});

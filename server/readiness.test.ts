import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readiness, serveReadinessSocket } from "./readiness";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "sonosphere-ready-"));
  dirs.push(dir);
  return dir;
};

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

test("reports ready when the database responds", async () => {
  let checks = 0;
  const response = await readiness(async () => void checks++);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("ready\n");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(checks).toBe(1);
});

test("reports not ready when the database check fails", async () => {
  const response = await readiness(async () => {
    throw new Error("database down");
  });
  expect(response.status).toBe(503);
  expect(await response.text()).toBe("not ready\n");
  expect(response.headers.get("cache-control")).toBe("no-store");
});

test("does not open a readiness socket without a path", () => {
  expect(serveReadinessSocket(undefined, async () => new Response("unused"))).toBeUndefined();
  expect(serveReadinessSocket("", async () => new Response("unused"))).toBeUndefined();
});

test("replaces a stale socket and serves the readiness response", async () => {
  const path = join(tempDir(), "ready.sock");
  writeFileSync(path, "stale");

  let checks = 0;
  const server = serveReadinessSocket(path, async () => {
    checks++;
    return readiness(async () => {});
  });
  expect(server).toBeDefined();

  try {
    const response = await fetch("http://localhost/health/ready", { unix: path } as RequestInit & { unix: string });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ready\n");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(checks).toBe(1);
  } finally {
    server!.stop(true);
  }
});

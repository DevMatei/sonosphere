import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readiness, serveReadinessSocket } from "../../server/readiness";

const config = Bun.spawnSync(["docker", "compose", "config", "--no-env-resolution", "--format", "json"]);
assert.equal(config.exitCode, 0, config.stderr.toString());
const { app } = JSON.parse(config.stdout.toString()).services;
assert.equal(app.deploy.replicas, 2);
const [mode, ...probe] = app.healthcheck.test;
assert.equal(mode, "CMD");
const relativeScratch = mkdtempSync("deploy/tests/.replicas.");
const scratch = join(process.cwd(), relativeScratch);
const sockets = [join(scratch, "first.sock"), join(scratch, "second.sock")];
let secondReady = true;
const first = serveReadinessSocket(sockets[0], () => readiness(async () => {}));
const second = serveReadinessSocket(sockets[1], () =>
  readiness(async () => {
    if (!secondReady) throw new Error("fixture database unavailable");
  })
);

async function check(socket: string) {
  return Bun.spawn(probe, {
    env: { PATH: process.env.PATH, READINESS_SOCKET: socket },
    stdout: "ignore",
    stderr: "inherit",
  }).exited;
}

try {
  assert.equal(await check(sockets[0]), 0);
  assert.equal(await check(sockets[1]), 0);
  secondReady = false;
  assert.equal(await check(sockets[0]), 0);
  assert.equal(await check(sockets[1]), 1);
  assert.equal(await check(join(scratch, "missing.sock")), 1);
  console.log("Compose readiness probe distinguishes healthy, unhealthy, and missing replica sockets");
} finally {
  await first?.stop(true);
  await second?.stop(true);
  rmSync(scratch, { recursive: true });
}

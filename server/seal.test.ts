import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "sonosphere-seal-"));
  dirs.push(dir);
  return dir;
};

const previous = {
  spotify: process.env.SPOTIFY_TOKEN_KEY,
  token: process.env.TOKEN_KEY,
  data: process.env.DATA_DIR,
};
const restoreEnv = () => {
  if (previous.spotify === undefined) delete process.env.SPOTIFY_TOKEN_KEY;
  else process.env.SPOTIFY_TOKEN_KEY = previous.spotify;
  if (previous.token === undefined) delete process.env.TOKEN_KEY;
  else process.env.TOKEN_KEY = previous.token;
  if (previous.data === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = previous.data;
};

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  restoreEnv();
});

test("seals and unseals a value with the environment key", async () => {
  process.env.SPOTIFY_TOKEN_KEY = "test-secret";
  delete process.env.TOKEN_KEY;
  const { seal, unseal } = await import(`./seal?env=${crypto.randomUUID()}`);

  const sealed = seal("refresh-token-abc");
  expect(sealed.split(".")).toHaveLength(4);
  expect(sealed.startsWith("v1.")).toBe(true);
  expect(unseal(sealed)).toBe("refresh-token-abc");
  expect(unseal(seal(""))).toBe("");
  expect(unseal(seal("héllo 🎵"))).toBe("héllo 🎵");
  expect(seal("same")).not.toBe(seal("same"));
  restoreEnv();
});

test("TOKEN_KEY is used when the legacy name is absent", async () => {
  delete process.env.SPOTIFY_TOKEN_KEY;
  process.env.TOKEN_KEY = "generic-secret";
  const { seal, unseal } = await import(`./seal?token=${crypto.randomUUID()}`);
  const sealed = seal("value");
  expect(unseal(sealed)).toBe("value");
  restoreEnv();
});

test("a value sealed under one key cannot be opened under another", async () => {
  process.env.SPOTIFY_TOKEN_KEY = "key-one";
  delete process.env.TOKEN_KEY;
  const first = await import(`./seal?one=${crypto.randomUUID()}`);
  const sealed = first.seal("secret");

  process.env.SPOTIFY_TOKEN_KEY = "key-two";
  const second = await import(`./seal?two=${crypto.randomUUID()}`);
  expect(first.unseal(sealed)).toBe("secret");
  expect(second.unseal(sealed)).toBeNull();
  restoreEnv();
});

test("unseal rejects malformed, truncated and tampered payloads", async () => {
  process.env.SPOTIFY_TOKEN_KEY = "tamper-key";
  const { seal, unseal } = await import(`./seal?tamper=${crypto.randomUUID()}`);
  const sealed = seal("payload");
  const [version, iv, tag, data] = sealed.split(".");
  expect(version).toBe("v1");

  expect(unseal("")).toBeNull();
  expect(unseal("not-sealed")).toBeNull();
  expect(unseal(`v2.${iv}.${tag}.${data}`)).toBeNull();
  expect(unseal(`v1.${iv}.${tag}`)).toBeNull();
  expect(unseal(`v1..${tag}.${data}`)).toBeNull();
  expect(unseal(`v1.${iv}..${data}`)).toBeNull();
  expect(unseal(`v1.${iv}.${tag}.`)).toBeNull();
  expect(unseal(`v1.${iv}.${tag}.${data!.slice(0, -2)}`)).toBeNull();

  const dataBytes = Buffer.from(data!, "base64url");
  dataBytes[0] = dataBytes[0]! ^ 1;
  expect(unseal(`v1.${iv}.${tag}.${dataBytes.toString("base64url")}`)).toBeNull();

  const tagBytes = Buffer.from(tag!, "base64url");
  tagBytes[0] = tagBytes[0]! ^ 1;
  expect(unseal(`v1.${iv}.${tagBytes.toString("base64url")}.${data}`)).toBeNull();
  expect(unseal(`v1.${iv}.!!.${data}`)).toBeNull();
  restoreEnv();
});

test("writes a 0600 key file when no environment key exists", async () => {
  delete process.env.SPOTIFY_TOKEN_KEY;
  delete process.env.TOKEN_KEY;
  const dir = tempDir();
  process.env.DATA_DIR = dir;
  const { seal, unseal } = await import(`./seal?file=${crypto.randomUUID()}`);

  const sealed = seal("file-backed");
  const file = join(dir, "token.key");
  const key = readFileSync(file, "utf8");
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(unseal(sealed)).toBe("file-backed");
});

test("reuses an existing key file across restarts", async () => {
  delete process.env.SPOTIFY_TOKEN_KEY;
  delete process.env.TOKEN_KEY;
  const dir = tempDir();
  process.env.DATA_DIR = dir;
  writeFileSync(join(dir, "token.key"), "ab".repeat(32));

  const first = await import(`./seal?restart-one=${crypto.randomUUID()}`);
  const sealed = first.seal("persisted");
  const second = await import(`./seal?restart-two=${crypto.randomUUID()}`);
  expect(second.unseal(sealed)).toBe("persisted");
  expect(readFileSync(join(dir, "token.key"), "utf8")).toBe("ab".repeat(32));
  restoreEnv();
});

import { expect, test } from "bun:test";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "convert.ts");

const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  )
);

async function run(input: Uint8Array, ...args: string[]) {
  const child = Bun.spawn([process.execPath, "--no-env-file", SCRIPT, ...args], {
    stdin: input,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [text, error, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, error, result: JSON.parse(text) as Record<string, unknown> };
}

test("the conversion command returns two WebP pictures and their dimensions", async () => {
  const input = new Uint8Array(await new Bun.Image(PNG).resize(6, 3).png().bytes());

  const { code, result } = await run(input);

  expect(code).toBe(0);
  expect(result.width).toBe(6);
  expect(result.height).toBe(3);
  const large = Buffer.from(result.large as string, "base64");
  const small = Buffer.from(result.small as string, "base64");
  expect(large.toString("ascii", 0, 4)).toBe("RIFF");
  expect(large.toString("ascii", 8, 12)).toBe("WEBP");
  expect(small.toString("ascii", 0, 4)).toBe("RIFF");
  expect((await new Bun.Image(large).metadata()).width).toBe(6);
  expect((await new Bun.Image(small).metadata()).width).toBe(6);
}, 30_000);

test("the preview command emits only the same small derivative", async () => {
  const input = new Uint8Array(await new Bun.Image(PNG).resize(600, 400).png().bytes());
  const { result: full } = await run(input);
  const { code, result } = await run(input, "--preview");

  expect(code).toBe(0);
  expect(result).toEqual({ small: full.small });
  const small = Buffer.from(result.small as string, "base64");
  expect(await new Bun.Image(small).metadata()).toMatchObject({ width: 300, height: 200 });
}, 30_000);

test("the command reports a decode failure instead of crashing", async () => {
  const { code, result } = await run(new Uint8Array([1, 2, 3, 4]));

  expect(code).toBe(0);
  expect(typeof result.error).toBe("string");
});

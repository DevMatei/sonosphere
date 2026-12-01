import { expect, test } from "bun:test";
import { dirname, normalize, join } from "node:path";
import shell from "../shared/i18n/en/shell";

async function dependencies(file: string, seen = new Set<string>()): Promise<Set<string>> {
  const keys = new Set<string>();
  if (seen.has(file) || file === "src/i18n.tsx") return keys;
  seen.add(file);
  const source = await Bun.file(new URL(`../${file}`, import.meta.url)).text();
  for (const [, key] of source.matchAll(/\bt[x]?\("([\w]+\.[\w]+)"/g)) keys.add(key);
  for (const [, relative] of source.matchAll(/(?:from\s*|import\()"(\.[^"\n]+)"/g)) {
    const path = normalize(join(dirname(file), relative));
    if (!path.startsWith("src/")) continue;
    for (const suffix of [".tsx", ".ts", "/index.tsx"]) {
      const child = path + suffix;
      if (!(await Bun.file(new URL(`../${child}`, import.meta.url)).exists())) continue;
      for (const key of await dependencies(child, seen)) keys.add(key);
      break;
    }
  }
  return keys;
}

test("route namespaces cover literal keys in pages and their shared features", async () => {
  const main = await Bun.file(new URL("./main.tsx", import.meta.url)).text();
  const routes = main.matchAll(/translatedPage\(\s*\(\) => import\("([^"]+)"\),([\s\S]*?)\)/g);
  let checked = 0;
  for (const [, relative, argumentsText] of routes) {
    const namespaces = new Set([...argumentsText.matchAll(/"(\w+)"/g)].map((match) => match[1]));
    for (const key of await dependencies(`src/${relative.slice(2)}.tsx`)) {
      const [namespace, entry] = key.split(".");
      if (["admin", "features", "sessions", "credits"].includes(namespace)) continue;
      const shared = shell[namespace as keyof typeof shell];
      expect(namespaces.has(namespace) || !!(shared && entry in shared), `${relative}: ${key}`).toBe(true);
    }
    checked++;
  }
  expect(checked).toBeGreaterThan(20);
});

import { execFileSync } from "node:child_process";
import { expect, test as base, type Page } from "@playwright/test";
import { databaseURL } from "./environment";

type Account = { username: string; password: string };

export const test = base.extend<{ account: Account }>({
  page: async ({ page, baseURL }, use) => {
    await page.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === baseURL) return route.fallback();
      return route.abort();
    });
    await use(page);
  },
  account: async ({}, use) => {
    const result = execFileSync("bun", ["--no-env-file", "seed-account.ts"], {
      cwd: import.meta.dirname,
      env: {
        PATH: process.env.PATH,
        E2E_POSTGRES_HOST: process.env.E2E_POSTGRES_HOST,
        DATABASE_URL: databaseURL,
        NODE_ENV: "production",
        PREFLIGHT: "1",
      },
      encoding: "utf8",
      timeout: 15_000,
    });
    await use(JSON.parse(result) as Account);
  },
});

export function navigation(page: Page) {
  return page.getByRole("navigation", { name: "Main", exact: true });
}

export async function signIn(page: Page, { username, password }: Account) {
  const main = page.getByRole("main");
  await main.locator('input[autocomplete="username"]').fill(username);
  await main.locator('input[autocomplete="current-password"]').fill(password);
  await main.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(navigation(page).getByRole("button", { name: `${username} menu` })).toBeVisible();
}

export { expect };

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test as base, type Page } from "@playwright/test";
import { baseURL, databaseURL } from "./environment";

type Account = { username: string; password: string };
const run = promisify(execFile);

async function seedAccount(...flags: string[]): Promise<Account> {
  const { stdout } = await run("bun", ["--no-env-file", "seed-account.ts", ...flags], {
    cwd: import.meta.dirname,
    env: { PATH: process.env.PATH, DATABASE_URL: databaseURL, NODE_ENV: "production", PREFLIGHT: "1" },
    encoding: "utf8",
    timeout: 15_000,
  });
  return JSON.parse(stdout) as Account;
}

function blockExternalRequests(page: Page) {
  const suffix = crypto.randomUUID().slice(0, 8);
  const address = `2001:db8::${suffix.slice(0, 4)}:${suffix.slice(4)}`;
  return page.route("**/*", (route) => {
    const request = route.request();
    if (new URL(request.url()).origin !== baseURL) return route.abort();
    return route.fallback({ headers: { ...request.headers(), "x-forwarded-for": address } });
  });
}

export const test = base.extend<{ account: Account; otherAccount: Account; moderator: Account; guestPage: Page }>({
  page: async ({ page }, use) => {
    await blockExternalRequests(page);
    await use(page);
  },
  guestPage: async ({ browser }, use) => {
    const page = await browser.newPage({ storageState: { cookies: [], origins: [] } });
    try {
      await blockExternalRequests(page);
      await use(page);
    } finally {
      await page.close();
    }
  },
  account: async ({}, use) => {
    await use(await seedAccount());
  },
  otherAccount: async ({}, use) => {
    await use(await seedAccount());
  },
  moderator: async ({}, use) => {
    await use(await seedAccount("--moderator"));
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

export async function signInAt(page: Page, account: Account, destination: string) {
  await page.goto(`/login?next=${encodeURIComponent(destination)}`);
  await signIn(page, account);
  await expect(page).toHaveURL(destination);
}

export async function seedScrobble(page: Page, track: string, artist: string) {
  const response = await page.request.post("/api/scrobble", { data: { track, artist } });
  await expect(response).toBeOK();
  expect(await response.json()).toMatchObject({ accepted: 1 });
}

export { expect };

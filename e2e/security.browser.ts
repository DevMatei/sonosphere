import { totpCode } from "../server/auth/totp-code";
import { expect, navigation, signInAt, test } from "./fixtures";

test("signup opens onboarding on mobile and preserves the new session on reload", async ({ page }) => {
  const username = `join${crypto.randomUUID().slice(0, 8)}`;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/join");
  const main = page.getByRole("main");
  await main.locator('input[autocomplete="username"]').fill(username);
  await main.locator('input[autocomplete="email"]').fill(`${username}@example.invalid`);
  await main.locator('input[autocomplete="new-password"]').fill(`start-${crypto.randomUUID()}`);
  await main.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page).toHaveURL("/welcome");
  await expect(main.getByRole("heading", { name: new RegExp(username) })).toBeVisible();
  await page.reload();
  await expect(main.getByRole("heading", { name: new RegExp(username) })).toBeVisible();
  const session = await page.request.get("/api/me");
  await expect(session).toBeOK();
  expect(await session.json()).toMatchObject({ user: { username } });
  expect((await page.request.post("/api/apps/listen-token", { data: {} })).status()).toBe(403);
});

test("two-factor setup protects a fresh login and a recovery code restores access", async ({
  account,
  page,
  guestPage,
}) => {
  await signInAt(page, account, "/settings/account");
  const settings = page
    .getByRole("main")
    .locator("section")
    .filter({
      has: page.getByRole("heading", { name: "Two-factor authentication", exact: true }),
    });
  const enable = settings.getByRole("button", { name: "Enable two-factor authentication", exact: true });
  await settings.locator('input[autocomplete="current-password"]').fill(account.password);
  await enable.click();
  const secret = await settings.getByRole("textbox", { name: /^Setup key\b/ }).inputValue();
  await settings.locator('input[autocomplete="one-time-code"]').fill(totpCode(secret, Math.floor(Date.now() / 30_000)));
  await enable.click();
  await expect(settings.getByText("Two-factor authentication is enabled.", { exact: true })).toBeVisible();
  const codes = (await settings.locator("pre").innerText()).trim().split(/\s+/);
  expect(codes).toHaveLength(10);

  await guestPage.goto("/login?next=%2Fsettings%2Faccount");
  const login = guestPage.getByRole("main");
  await login.locator('input[autocomplete="username"]').fill(account.username);
  await login.locator('input[autocomplete="current-password"]').fill(account.password);
  await login.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(login.getByRole("heading", { name: "Two-factor authentication", exact: true })).toBeVisible();
  expect((await guestPage.request.get("/api/apps")).status()).toBe(401);
  await login.locator('input[autocomplete="one-time-code"]').fill(codes[0]);
  await login.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(guestPage).toHaveURL("/settings/account");
  await expect(navigation(guestPage).getByRole("button", { name: `${account.username} menu` })).toBeVisible();
  const status = await guestPage.request.get("/api/me/totp");
  await expect(status).toBeOK();
  expect(await status.json()).toMatchObject({ enabled: true, recoveryRemaining: 9 });
});

test("a profile report reaches staff and a moderator can resolve it", async ({
  page,
  account,
  otherAccount,
  guestPage,
  moderator,
}) => {
  const detail = `Report detail from ${account.username}`;
  await signInAt(page, account, `/user/${otherAccount.username}`);
  const main = page.getByRole("main");
  await main.getByRole("button", { name: `More actions for ${otherAccount.username}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Report profile", exact: true }).click();
  const report = page.getByRole("dialog", { name: "Report to moderators", exact: true });
  await report.getByRole("textbox", { name: /^Additional details\b/ }).fill(detail);
  await report.getByRole("button", { name: "Submit report", exact: true }).click();
  await expect(report.getByText("Thanks. A moderator will take a look.", { exact: true })).toBeVisible();

  await signInAt(guestPage, moderator, "/admin/reports");
  const item = guestPage.getByRole("listitem").filter({ hasText: detail });
  await item.getByRole("button", { name: "Dismiss", exact: true }).click();
  const decision = guestPage.getByRole("dialog", { name: "Dismiss report", exact: true });
  await decision.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(item).toHaveCount(0);
  await guestPage.getByRole("button", { name: "Resolved", exact: true }).click();
  await expect(item).toContainText(moderator.username);
});

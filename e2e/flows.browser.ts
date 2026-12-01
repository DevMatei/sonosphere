import { expect, navigation, signIn, test } from "./fixtures";

test("manual scrobble survives reload and appears in the public library", { tag: "@smoke" }, async ({
  page,
  account,
  guestPage,
}) => {
  await page.goto("/scrobble");
  await expect(page).toHaveURL("/login?next=%2Fscrobble");
  await signIn(page, account);
  await expect(page).toHaveURL("/scrobble");

  const main = page.getByRole("main");
  const track = `Smoke track ${account.username}`;
  const artist = `Smoke artist ${account.username}`;
  await main.getByRole("combobox", { name: /^Track\b/ }).fill(track);
  await main.getByRole("combobox", { name: /^Artist\b/ }).fill(artist);
  await main.getByRole("button", { name: "Scrobble", exact: true }).click();
  await expect(main.getByText(`Scrobbled “${track}” by ${artist}.`, { exact: true })).toBeVisible();

  const recent = main.getByRole("row").filter({ hasText: track });
  await expect(recent).toContainText(artist);
  await page.reload();
  await expect(recent).toContainText(artist);

  await guestPage.goto(`/user/${account.username}/library`);
  await expect(navigation(guestPage).getByRole("link", { name: "Log in", exact: true })).toBeVisible();
  const publicScrobble = guestPage.getByRole("main").getByRole("row").filter({ hasText: track });
  await expect(publicScrobble).toContainText(artist);
});

test("journal draft is restored, then published, edited and deleted", async ({ page, account }) => {
  const journal = `/user/${account.username}/journal`;
  await page.goto(`/login?next=${encodeURIComponent(journal)}`);
  await signIn(page, account);

  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Write a post" }).click();
  const title = "A browser smoke journal post";
  const body = "I listened to a new record this morning.";
  const editor = main.getByRole("textbox", { name: "Post", exact: true });
  const titleInput = main.getByRole("textbox", { name: /^Title\b/ });
  await titleInput.fill(title);
  await editor.fill(body);
  await expect
    .poll(() =>
      page.evaluate(
        (name) => JSON.parse(localStorage.getItem(`spin.journal.draft:${name}:new`) ?? "null"),
        account.username
      )
    )
    .toEqual({ title, body });
  await page.reload();
  await expect(editor).toHaveText(body);
  await main.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(main.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(main.getByText(body, { exact: true })).toBeVisible();

  const revised = "A revised browser journal post";
  await main.getByRole("link", { name: "Edit", exact: true }).click();
  await titleInput.fill(revised);
  await main.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(main.getByRole("heading", { name: revised, exact: true })).toBeVisible();
  await page.reload();
  await expect(main.getByRole("heading", { name: revised, exact: true })).toBeVisible();

  await main.getByRole("button", { name: "Delete", exact: true }).click();
  await main.getByRole("button", { name: "Delete this post", exact: true }).click();
  await expect(page).toHaveURL(journal);
  await expect(main.getByText(/You haven't written anything yet/)).toBeVisible();
});

test("account password change survives logout and a fresh signed-in startup", async ({ page, account }) => {
  await page.goto("/login?next=%2Fsettings%2Faccount");
  await signIn(page, account);
  await expect(page).toHaveURL("/settings/account");

  const main = page.getByRole("main");
  const password = `updated-${crypto.randomUUID()}`;
  const changePassword = main.getByRole("button", { name: "Change password", exact: true });
  const passwordForm = main.locator("form").filter({
    has: page.getByRole("button", { name: "Change password", exact: true }),
  });
  const currentPassword = passwordForm.locator('input[autocomplete="current-password"]');
  await currentPassword.fill(account.password);
  await passwordForm.locator('input[autocomplete="new-password"]').fill(password);
  await changePassword.click();
  await expect(main.getByText("Password changed. Other devices were signed out.", { exact: true })).toBeVisible();

  const nav = navigation(page);
  const menu = nav.getByRole("button", { name: `${account.username} menu` });
  await menu.click();
  await page.getByRole("menuitem", { name: "Log out", exact: true }).click();
  await expect(nav.getByRole("link", { name: "Log in" })).toBeVisible();
  await page.goto("/login?next=%2Fsettings%2Faccount");
  await signIn(page, { ...account, password });
  await page.reload();
  await expect(menu).toBeVisible();
  await expect(currentPassword).toBeVisible();
});

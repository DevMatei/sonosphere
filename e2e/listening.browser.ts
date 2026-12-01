import { expect, navigation, seedScrobble, signInAt, test } from "./fixtures";

test("catalogue search finds a scrobbled track and loving it persists", async ({ page, account }) => {
  const track = `Discover ${account.username}`;
  const artist = `Discovery artist ${account.username}`;
  await signInAt(page, account, "/");
  await seedScrobble(page, track, artist);

  await navigation(page).getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByRole("textbox", { name: "Search for music" });
  await search.fill(track);
  await search.press("Enter");
  const main = page.getByRole("main");
  await main.getByText(track, { exact: true }).click();
  await expect(main.getByRole("heading", { name: track, exact: true })).toBeVisible();
  await main.getByRole("button", { name: "Love this track", exact: true }).click();
  await expect(main.getByRole("button", { name: "Unlove this track", exact: true })).toBeVisible();

  const loved = `/user/${account.username}/loved`;
  await page.goto(loved);
  await main.getByText(track, { exact: true }).click();
  await main.getByRole("button", { name: "Unlove this track", exact: true }).click();
  await expect(main.getByRole("button", { name: "Love this track", exact: true })).toBeVisible();
  await page.goto(loved);
  await expect(main.getByText("No loved tracks yet.", { exact: false })).toBeVisible();
});

test("library corrections and deletions persist after reload", async ({ page, account }) => {
  const library = `/user/${account.username}/library`;
  const track = `Edit ${account.username}`;
  const corrected = `Corrected ${account.username}`;
  const artist = `Library artist ${account.username}`;
  await signInAt(page, account, library);
  await seedScrobble(page, track, artist);
  await page.reload();

  const main = page.getByRole("main");
  await main.getByRole("row").filter({ hasText: track }).hover();
  await main.getByRole("button", { name: `Scrobble actions for ${track}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit scrobble", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit scrobble", exact: true });
  await editor.getByRole("textbox", { name: /^Track\b/ }).fill(corrected);
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(main.getByText(corrected, { exact: true })).toBeVisible();
  await page.reload();
  await expect(main.getByText(corrected, { exact: true })).toBeVisible();
  await expect(main.getByText(track, { exact: true })).toHaveCount(0);

  await main.getByRole("row").filter({ hasText: corrected }).hover();
  await main.getByRole("button", { name: `Scrobble actions for ${corrected}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete scrobble", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete scrobble", exact: true }).click();
  await expect(main.getByText(corrected, { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(main.getByText("No tracks to show yet.", { exact: true })).toBeVisible();
});

test("private listening hides public history and feeds while preserving owner access", async ({
  page,
  guestPage,
  account,
}) => {
  const library = `/user/${account.username}/library`;
  const track = `Private ${account.username}`;
  const recentFeed = `/api/feeds/${account.username}/recent`;
  const main = page.getByRole("main");
  await signInAt(page, account, "/settings/privacy");
  await seedScrobble(page, track, "Private listening artist");
  await guestPage.goto(library);
  await expect(guestPage.getByRole("main").getByText(track, { exact: true })).toBeVisible();
  const publicFeed = await guestPage.request.get(recentFeed);
  await expect(publicFeed).toBeOK();
  expect(await publicFeed.text()).toContain(track);

  const privacy = main.getByRole("checkbox", { name: "Keep all my listening private", exact: true });
  await privacy.click();
  await expect(main.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(privacy).toBeChecked();
  await guestPage.reload();
  await expect(
    guestPage.getByText(`${account.username} keeps their listening private.`, { exact: true })
  ).toBeVisible();
  await expect(guestPage.getByRole("link", { name: track, exact: true })).toHaveCount(0);
  const feed = await guestPage.request.get(recentFeed);
  expect(feed.status()).toBe(403);
  expect(await feed.text()).not.toContain(track);

  await page.goto(library);
  await expect(main.getByText(track, { exact: true })).toBeVisible();
});

test("the public listening report includes a newly scrobbled track in the charts", async ({
  page,
  account,
  guestPage,
}) => {
  const track = `Report track ${account.username}`;
  const artist = `Report artist ${account.username}`;
  await signInAt(page, account, "/");
  await seedScrobble(page, track, artist);

  await guestPage.goto(`/user/${account.username}/listening-report/all`);
  const main = guestPage.getByRole("main");
  const top = main.locator("section").filter({
    has: guestPage.getByRole("heading", { name: "Top tracks", exact: true }),
  });
  await expect(top.getByRole("row").filter({ hasText: track })).toContainText(artist);
});

test("a downloaded scrobble CSV can be previewed, uploaded and cancelled", async ({ page, account }) => {
  const track = `Portable ${account.username}`;
  const artist = `Export artist ${account.username}`;
  await signInAt(page, account, "/settings/data");
  await seedScrobble(page, track, artist);

  const main = page.getByRole("main");
  const history = main.locator("section").filter({
    has: page.getByRole("heading", { name: "Export your scrobbles", exact: true }),
  });
  const downloading = page.waitForEvent("download");
  await history.getByRole("link", { name: "Download CSV", exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/\.csv$/);
  const buffer = Buffer.from(await Bun.file(await download.path()).arrayBuffer());
  expect(buffer.toString()).toContain(track);

  await page.goto("/import");
  await main.locator('input[type="file"]').setInputFiles({
    name: download.suggestedFilename(),
    mimeType: "text/csv",
    buffer,
  });
  const preview = main.getByRole("row").filter({ hasText: track });
  await expect(preview).toContainText(artist);
  await main.getByRole("button", { name: /^Import 1\b/ }).click();
  await expect.poll(async () => (await (await page.request.get("/api/import")).json()).job?.status).toBe("queued");
  await page.reload();
  await main.getByRole("button", { name: "Cancel import", exact: true }).click();
  await expect(main.getByText(/^The import .* was cancelled\./)).toBeVisible();
});

import { expect, navigation, test } from "./fixtures";

const chartsChunk = /\/assets\/charts-[^/]+\.js$/;

test("guest startup loads real scripts, styles and fonts and supports client navigation", { tag: "@smoke" }, async ({
  page,
}) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  const assets = ["script", "stylesheet", "font"].map((type) =>
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.startsWith("/assets/") && response.request().resourceType() === type
    )
  );

  await page.goto("/");
  const nav = navigation(page);
  await expect(nav.getByRole("button", { name: "Search", exact: true })).toBeVisible();
  await expect(page.getByRole("main").getByRole("heading", { name: "Track what you love." })).toBeVisible();
  for (const asset of await Promise.all(assets)) expect(asset.ok(), asset.url()).toBe(true);
  await expect(page.locator("#app-styles")).toHaveAttribute("media", "all");

  await page.evaluate(() => Reflect.set(window, "__browserSmokeNavigation", true));
  await nav.getByRole("link", { name: "Log in" }).click();
  await expect(page.getByRole("main").getByRole("heading", { name: "Log in", exact: true })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "__browserSmokeNavigation"))).toBe(true);
  await page.goBack();
  await expect(page.getByRole("main").getByRole("heading", { name: "Track what you love." })).toBeVisible();
  expect(errors).toEqual([]);
});

test("search shows loading and a usable error, then recovers on a new query", async ({ page }) => {
  const term = "missing browser smoke track";
  const matchesFailedQuery = (url: URL) => url.pathname === "/api/search" && url.searchParams.get("q") === term;
  const failure = Promise.withResolvers<void>();
  await page.route(matchesFailedQuery, async (route) => {
    await failure.promise;
    await route.fulfill({ status: 503, json: { error: "Search temporarily unavailable" } });
  });

  await page.goto("/");
  await navigation(page).getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByRole("textbox", { name: "Search for music" });
  await search.fill(term);
  try {
    const pending = page.waitForRequest((request) => matchesFailedQuery(new URL(request.url())));
    await search.press("Enter");
    await pending;
    await expect(page).toHaveURL(`/search?q=${encodeURIComponent(term)}`);
    await expect(page.getByRole("main").getByRole("status", { name: "Loading" })).toBeVisible();
    await expect(navigation(page).getByRole("link", { name: "Home" })).toBeVisible();
  } finally {
    failure.resolve();
  }

  await expect(page.getByText("Search temporarily unavailable", { exact: false })).toBeVisible();
  await navigation(page).getByRole("button", { name: "Search", exact: true }).click();
  await search.fill("another missing browser track");
  await search.press("Enter");
  await expect(page.getByText(/No music found for “another missing browser track”/)).toBeVisible();
});

test("a stale lazy chunk reloads once and renders the original destination", async ({ page }) => {
  let navigations = 0;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && new URL(request.url()).pathname === "/charts") navigations++;
  });
  await page.route(chartsChunk, (route) => route.fulfill({ status: 404 }), { times: 1 });
  await page.goto("/charts", { waitUntil: "commit" });
  await expect.poll(() => navigations).toBe(2);
  await expect(page.getByRole("main").getByRole("heading", { name: "Charts", exact: true })).toBeVisible();
  expect(navigations).toBe(2);
});

test("a persistently missing lazy chunk stops at the error boundary after one reload", async ({ page }) => {
  let failures = 0;
  await page.route(chartsChunk, (route) => {
    failures++;
    return route.fulfill({ status: 404 });
  });
  await page.goto("/charts", { waitUntil: "commit" });
  await expect.poll(() => failures).toBe(2);
  await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
  await expect(page).toHaveURL("/charts");
});

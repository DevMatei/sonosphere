import { expect, signInAt, test } from "./fixtures";

test("a playlist owner adds and reorders tracks and a guest sees the saved order", async ({
  page,
  account,
  guestPage,
}) => {
  const title = `Playlist ${account.username}`;
  const first = `First ${account.username}`;
  const second = `Second ${account.username}`;
  await signInAt(page, account, `/user/${account.username}/playlists`);
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "New playlist title", exact: true }).fill(title);
  await main.getByRole("button", { name: "Create playlist", exact: true }).click();
  await expect(main.getByRole("heading", { name: title, exact: true })).toBeVisible();
  const playlist = new URL(page.url()).pathname;

  await main.getByRole("textbox", { name: "Artist", exact: true }).fill(`Playlist artist ${account.username}`);
  const track = main.getByRole("textbox", { name: "Track", exact: true });
  const add = main.getByRole("button", { name: "Add track", exact: true });
  await track.fill(first);
  await add.click();
  await expect(main.getByText(first, { exact: true })).toBeVisible();
  await track.fill(second);
  await add.click();
  await main.getByRole("button", { name: `Move ${second} up`, exact: true }).click();
  const rows = main.getByRole("row").filter({ hasText: new RegExp(`${first}|${second}`) });
  await expect(rows).toHaveText([new RegExp(second), new RegExp(first)]);

  await guestPage.goto(playlist);
  const guestMain = guestPage.getByRole("main");
  await expect(guestMain.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(guestMain.getByRole("row").filter({ hasText: new RegExp(`${first}|${second}`) })).toHaveText([
    new RegExp(second),
    new RegExp(first),
  ]);
  await expect(guestMain.getByRole("button", { name: "Edit details", exact: true })).toHaveCount(0);
});

test("follow creates a notification and blocking removes the follower", async ({
  page,
  account,
  guestPage,
  otherAccount,
}) => {
  const profile = `/user/${otherAccount.username}`;
  await signInAt(page, account, profile);
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "Follow", exact: true }).click();
  await expect(main.getByRole("button", { name: "Following", exact: true })).toBeVisible();

  await signInAt(guestPage, otherAccount, "/inbox");
  const inbox = guestPage.getByRole("main");
  await expect(inbox.getByText(/started following you/)).toBeVisible();
  await guestPage.goto(`/user/${account.username}`);
  await inbox.getByRole("button", { name: `More actions for ${account.username}`, exact: true }).click();
  await guestPage.getByRole("menuitem", { name: "Block user", exact: true }).click();
  await expect(inbox.getByRole("button", { name: "Unblock", exact: true })).toBeVisible();

  await page.goto(`${profile}/followers`);
  await expect(main.getByText("No followers yet.", { exact: true })).toBeVisible();
});

test("a message request needs recipient acceptance before the conversation is in their inbox", async ({
  page,
  guestPage,
  account,
  otherAccount,
}) => {
  const message = `Hello from ${account.username}`;
  const reply = `Hello back from ${otherAccount.username}`;
  await signInAt(page, account, `/messages/to/${otherAccount.username}`);
  const main = page.getByRole("main");
  await main.getByRole("textbox", { name: "Message", exact: true }).fill(message);
  await main.getByRole("button", { name: "Send", exact: true }).click();
  await expect(main.getByText(message, { exact: true })).toBeVisible();

  await signInAt(guestPage, otherAccount, "/messages/requests");
  const recipient = guestPage.getByRole("main");
  await recipient.getByRole("link", { name: new RegExp(account.username) }).click();
  await expect(recipient.getByText(message, { exact: true })).toBeVisible();
  await recipient.getByRole("button", { name: "Accept", exact: true }).click();
  await recipient.getByRole("textbox", { name: "Message", exact: true }).fill(reply);
  await recipient.getByRole("button", { name: "Send", exact: true }).click();
  await expect(recipient.getByRole("button", { name: reply, exact: true })).toBeVisible();
  await guestPage.goto("/messages");
  await expect(recipient.getByRole("link", { name: new RegExp(account.username) })).toBeVisible();

  await page.reload();
  await expect(main.getByRole("button", { name: reply, exact: true })).toBeVisible();
});

test("event RSVP changes reach the public attendee list and non-owners cannot edit", async ({
  page,
  account,
  guestPage,
  otherAccount,
}) => {
  const title = `Concert ${account.username}`;
  await signInAt(page, account, "/events");
  const created = await page.request.post("/api/events", {
    data: {
      title,
      artists: ["Browser Test Ensemble"],
      venue: "Browser Test Hall",
      city: "Paris",
      country: "France",
      timezone: "Europe/Paris",
      when: "2035-04-05T19:00",
    },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  const path = `/event/${id}`;

  await signInAt(guestPage, otherAccount, path);
  const main = guestPage.getByRole("main");
  await expect(main.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(main.getByRole("link", { name: "Edit event", exact: true })).toHaveCount(0);
  expect((await guestPage.request.delete(`/api${path}`)).status()).toBe(403);
  await main.getByRole("button", { name: "I'm going", exact: true }).click();
  await expect(main.getByRole("button", { name: "Going", exact: true })).toBeVisible();
  await guestPage.reload();
  await expect(main.getByRole("heading", { name: "Going (2)", exact: true })).toBeVisible();
  await main.getByRole("button", { name: "Going", exact: true }).click();
  await expect(main.getByRole("heading", { name: "Going (1)", exact: true })).toBeVisible();
});

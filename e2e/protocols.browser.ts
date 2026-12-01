import { expect, signInAt, test } from "./fixtures";

test("production readiness, public docs and authentication boundary respond", { tag: "@smoke" }, async ({
  request,
}) => {
  const readiness = await request.get("/health/ready");
  await expect(readiness).toBeOK();
  expect(await readiness.text()).toBe("ready\n");
  expect(readiness.headers()["cache-control"]).toBe("no-store");

  const help = await request.get("/help");
  await expect(help).toBeOK();
  expect(await help.text()).toContain("Scrobbling help");

  const openapi = await request.get("/openapi.json");
  await expect(openapi).toBeOK();
  const { paths } = await openapi.json();
  expect(paths["/2.0/"]).toHaveProperty("get");
  expect(paths["/1/submit-listens"]).toHaveProperty("post");
  const manifest = await request.get("/manifest.webmanifest");
  await expect(manifest).toBeOK();
  expect(await manifest.json()).toMatchObject({ name: "Sonosphere", start_url: "/", display: "standalone" });
  expect((await request.post("/api/scrobble", { data: { track: "Unauthenticated", artist: "Smoke" } })).status()).toBe(
    401
  );
});

test("ListenBrainz ingestion, deduplication and revocation work across public read APIs", async ({
  page,
  account,
  request,
}) => {
  await signInAt(page, account, "/");
  const issued = await page.request.post("/api/apps/listen-token", { data: {} });
  await expect(issued).toBeOK();
  const { token } = await issued.json();
  const headers = { Authorization: `Token ${token}` };
  const track = `Protocol track ${account.username}`;
  const artist = `Protocol artist ${account.username}`;
  const listenedAt = Math.floor(Date.now() / 1000) - 60;
  const trackMetadata = { track_name: track, artist_name: artist };
  const data = {
    listen_type: "single",
    payload: [{ listened_at: listenedAt, track_metadata: trackMetadata }],
  };

  const playing = await request.post("/1/submit-listens", {
    headers,
    data: { listen_type: "playing_now", payload: [{ track_metadata: trackMetadata }] },
  });
  await expect(playing).toBeOK();
  const snapshot = await request.get("/api/user/nowplaying", { params: { name: account.username } });
  await expect(snapshot).toBeOK();
  expect(await snapshot.json()).toMatchObject({ nowPlaying: { title: track, artist } });
  const unplayed = await request.get(`/1/user/${account.username}/listens`);
  await expect(unplayed).toBeOK();
  expect(await unplayed.json()).toMatchObject({ payload: { count: 0, listens: [] } });

  for (let attempt = 0; attempt < 2; attempt++) {
    const submission = await request.post("/1/submit-listens", { headers, data });
    await expect(submission).toBeOK();
  }
  const listens = await request.get(`/1/user/${account.username}/listens`);
  await expect(listens).toBeOK();
  expect(await listens.json()).toMatchObject({
    payload: {
      count: 1,
      listens: [{ listened_at: listenedAt, track_metadata: trackMetadata }],
    },
  });

  const recent = await request.get("/2.0/", {
    params: { method: "user.getrecenttracks", user: account.username, format: "json" },
  });
  await expect(recent).toBeOK();
  const { recenttracks } = await recent.json();
  expect(recenttracks.track.filter((entry: { date?: unknown }) => entry.date)).toMatchObject([
    { name: track, date: { uts: String(listenedAt) } },
  ]);

  const applications = await page.request.get("/api/apps");
  await expect(applications).toBeOK();
  const { sessions } = await applications.json();
  expect(sessions).toHaveLength(1);
  await expect(await page.request.post("/api/apps/revoke", { data: { key: sessions[0].key } })).toBeOK();
  expect((await request.post("/1/submit-listens", { headers, data })).status()).toBe(401);
});

test("a registered Last.fm client can sign in and submit a scrobble", async ({ account, page, request }) => {
  await signInAt(page, account, "/");
  await expect(await page.request.post("/api/apps", { data: { name: "Browser test player" } })).toBeOK();
  const applications = await page.request.get("/api/apps");
  await expect(applications).toBeOK();
  const { items } = await applications.json();
  expect(items).toHaveLength(1);
  const { apiKey, secret } = items[0] as { apiKey: string; secret: string };

  const call = (params: Record<string, string>) => {
    const form: Record<string, string> = { ...params, api_key: apiKey };
    const signed = Object.keys(form)
      .sort()
      .map((key) => key + form[key])
      .join("");
    const api_sig = Bun.MD5.hash(signed + secret, "hex");
    return request.post("/2.0/", { form: { ...form, api_sig, format: "json" } });
  };

  const login = await call({
    method: "auth.getMobileSession",
    username: account.username,
    password: account.password,
  });
  await expect(login).toBeOK();
  const { session } = await login.json();
  expect(session.name).toBe(account.username);

  const track = `Last.fm track ${account.username}`;
  const artist = `Last.fm artist ${account.username}`;
  const playedAt = Math.floor(Date.now() / 1000) - 60;
  const submitted = await call({
    method: "track.scrobble",
    sk: session.key,
    artist,
    track,
    timestamp: String(playedAt),
  });
  await expect(submitted).toBeOK();
  expect(await submitted.json()).toMatchObject({ scrobbles: { "@attr": { accepted: 1, ignored: 0 } } });

  const history = await request.get(`/1/user/${account.username}/listens`);
  await expect(history).toBeOK();
  expect(await history.json()).toMatchObject({
    payload: {
      count: 1,
      listens: [{ listened_at: playedAt, track_metadata: { track_name: track, artist_name: artist } }],
    },
  });
});

test("regular members cannot load the staff portal or call its moderation API", async ({ page, account }) => {
  await signInAt(page, account, "/admin/reports");
  await expect(page.getByText("This area is for moderators and admins.", { exact: true })).toBeVisible();
  expect((await page.request.get("/api/admin/reports")).status()).toBe(403);
});

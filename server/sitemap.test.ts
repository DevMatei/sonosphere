import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { albums, artists, events, journals, playlists, tags, tracks, users } from "./db/schema";

const state = {
  rows: new Map<unknown, unknown[]>(),
  executeRows: [] as { kind: number; first: number | null; last: number | null }[],
  executeError: null as Error | null,
  executes: 0,
  selects: 0,
};

mock.module("./db/client", () => {
  let table: unknown;
  const chain = {
    from(value: unknown) {
      table = value;
      return chain;
    },
    innerJoin() {
      return chain;
    },
    where() {
      return chain;
    },
    orderBy() {
      return chain;
    },
    then(resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) {
      return Promise.resolve(state.rows.get(table) ?? []).then(resolve, reject);
    },
  };
  return {
    db: {
      select: () => {
        state.selects++;
        return chain;
      },
      execute: async () => {
        state.executes++;
        if (state.executeError) throw state.executeError;
        return state.executeRows;
      },
    },
    pg: {},
    databaseUrl: "postgres://unused",
    preflight: false,
    transact: async () => {
      throw new Error("unexpected transaction");
    },
    retrySql: async () => {
      throw new Error("unexpected query");
    },
    transactRetry: async () => {
      throw new Error("unexpected transaction");
    },
  };
});

const previousSiteUrl = process.env.SITE_URL;
process.env.SITE_URL = "https://sonosphere.test";
const { crawlerRoutes } = await import(`./sitemap.ts?test=${crypto.randomUUID()}`);

afterAll(() => {
  if (previousSiteUrl === undefined) delete process.env.SITE_URL;
  else process.env.SITE_URL = previousSiteUrl;
});

beforeEach(() => {
  state.rows = new Map();
  state.executeRows = [];
  state.executeError = null;
  state.executes = 0;
  state.selects = 0;
});

const get = (path: string) => {
  const handler = (
    path.startsWith("/sitemaps/") && path !== "/sitemaps/pages.xml"
      ? crawlerRoutes["/sitemaps/*"]
      : crawlerRoutes[path as keyof typeof crawlerRoutes]
  ) as (req: Request) => Response | Promise<Response>;
  return handler(new Request(`https://sonosphere.test${path}`));
};

test("serves robots.txt pointing at the sitemap", async () => {
  const response = await get("/robots.txt");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
  expect(await response.text()).toBe("User-agent: *\nAllow: /\nSitemap: https://sonosphere.test/sitemap.xml\n");
});

test("serves the static pages sitemap", async () => {
  const response = await get("/sitemaps/pages.xml");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("public, max-age=900");

  const body = await response.text();
  expect(body).toStartWith('<?xml version="1.0" encoding="UTF-8"?>');
  expect(body).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
  expect(body).toContain("<loc>https://sonosphere.test/</loc>");
  expect(body).toContain("<loc>https://sonosphere.test/charts</loc>");
  expect(body).toContain("<loc>https://sonosphere.test/developers</loc>");
});

test("indexes pages, caches them and recovers after a database failure", async () => {
  state.executeError = new Error("database down");
  await expect(get("/sitemap.xml")).rejects.toThrow("database down");
  expect(state.executes).toBe(1);

  state.executeError = null;
  state.executeRows = [
    { kind: 0, first: 0, last: 0 },
    { kind: 2, first: 0, last: 5 },
    { kind: 7, first: 2, last: 2 },
  ];
  const response = await get("/sitemap.xml");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8");
  const body = await response.text();
  expect(body).toStartWith('<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex');
  expect(body).toContain("<loc>https://sonosphere.test/sitemaps/pages.xml</loc>");
  expect(body).toContain("<loc>https://sonosphere.test/sitemaps/artists-0.xml</loc>");
  expect(body).toContain("<loc>https://sonosphere.test/sitemaps/tracks-5.xml</loc>");
  expect(body).toContain("<loc>https://sonosphere.test/sitemaps/journals-2.xml</loc>");
  expect(state.executes).toBe(2);

  const cached = await get("/sitemap.xml");
  expect(await cached.text()).toBe(body);
  expect(state.executes).toBe(2);

  state.executeRows = [
    { kind: 0, first: 2, last: 4 },
    { kind: 1, first: null, last: null },
    { kind: 7, first: 2, last: 2 },
  ];
  const realNow = Date.now;
  Date.now = () => realNow() + 3 * 60 * 60 * 1000 + 1;
  try {
    const expired = await get("/sitemap.xml");
    const rebuilt = await expired.text();
    expect(rebuilt).toContain("<loc>https://sonosphere.test/sitemaps/artists-2.xml</loc>");
    expect(rebuilt).toContain("<loc>https://sonosphere.test/sitemaps/artists-4.xml</loc>");
    expect(rebuilt).toContain("<loc>https://sonosphere.test/sitemaps/journals-2.xml</loc>");
    expect(rebuilt).not.toContain("artists-0.xml");
    expect(rebuilt).not.toContain("albums-");
    expect(state.executes).toBe(3);
  } finally {
    Date.now = realNow;
  }
});

test("renders each kind of sitemap with deduplicated absolute URLs", async () => {
  const cases: [string, unknown, unknown[], string[]][] = [
    [
      "artists",
      artists,
      [{ name: "Radiohead" }, { name: "A & B" }, { name: "Radiohead" }],
      ["https://sonosphere.test/music/Radiohead", "https://sonosphere.test/music/A+%26+B"],
    ],
    [
      "albums",
      albums,
      [{ artist: "Radiohead", title: "OK Computer" }],
      ["https://sonosphere.test/music/Radiohead/OK+Computer"],
    ],
    [
      "tracks",
      tracks,
      [{ artist: "Radiohead", title: "Airbag" }],
      ["https://sonosphere.test/music/Radiohead/_/Airbag"],
    ],
    ["tags", tags, [{ name: "shoegaze" }], ["https://sonosphere.test/tag/shoegaze"]],
    ["events", events, [{ id: 42 }], ["https://sonosphere.test/event/42"]],
    ["playlists", playlists, [{ id: 9 }], ["https://sonosphere.test/playlist/9"]],
    ["listeners", users, [{ name: "alice" }], ["https://sonosphere.test/user/alice"]],
    ["journals", journals, [{ id: 3, name: "alice" }], ["https://sonosphere.test/user/alice/journal/3"]],
  ];

  for (const [kind, table, rows, expected] of cases) {
    state.rows = new Map([[table, rows]]);
    state.selects = 0;
    const response = await get(`/sitemaps/${kind}-0.xml`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=900");
    const body = await response.text();
    for (const url of expected) expect(body).toContain(`<loc>${url}</loc>`);
    expect(body.match(/<loc>/g)).toHaveLength(expected.length);
    expect(state.selects).toBe(1);
  }
});

test("caches each sitemap page for fifteen minutes", async () => {
  state.rows = new Map([[artists, [{ name: "Radiohead" }]]]);
  const first = await get("/sitemaps/artists-1.xml");
  const body = await first.text();
  expect(state.selects).toBe(1);

  state.rows = new Map();
  const cached = await get("/sitemaps/artists-1.xml");
  expect(await cached.text()).toBe(body);
  expect(state.selects).toBe(1);

  const realNow = Date.now;
  Date.now = () => realNow() + 15 * 60 * 1000 + 1;
  try {
    state.rows = new Map([[artists, [{ name: "Thom Yorke" }]]]);
    const expired = await get("/sitemaps/artists-1.xml");
    expect(await expired.text()).toContain("<loc>https://sonosphere.test/music/Thom+Yorke</loc>");
    expect(state.selects).toBe(2);
  } finally {
    Date.now = realNow;
  }
});

test("rejects unknown kinds and malformed sitemap names", async () => {
  for (const path of ["/sitemaps/nope-0.xml", "/sitemaps/artists-abc.xml", "/sitemaps/artists-0.json"]) {
    const response = await get(path);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Not found");
  }
  expect(state.selects).toBe(0);
});

test("rejects page numbers whose first id overflows the id column", async () => {
  const response = await get("/sitemaps/artists-999999.xml");
  expect(response.status).toBe(404);
  expect(await response.text()).toBe("Not found");
  expect(state.selects).toBe(0);
});

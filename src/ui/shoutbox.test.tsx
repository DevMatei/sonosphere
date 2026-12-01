import "../test-i18n";
import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import * as lib from "../lib";
import { AuthContext } from "../lib";
import type { Me } from "../../shared/auth";
import type { ShoutList, ShoutPath } from "../../shared/shouts";

let wall: { data: ShoutList | null; error: null; loading: false } = { data: null, error: null, loading: false };
let linkedPages: Map<string, ShoutPath | ShoutList> | null = null;

mock.module("../lib", () => ({
  ...lib,
  useApi: (path: string | null) => ({
    ...wall,
    data: linkedPages && path ? (linkedPages.get(path) ?? null) : wall.data,
    reload: () => {},
    setData: () => {},
  }),
}));

const { ReportButton, Shoutbox } = await import("./shoutbox");

const me = {
  id: 1,
  username: "owner",
  usernameFont: "default",
  cosmetics: [],
  image: null,
} as unknown as Me;

const author = {
  username: "listener",
  usernameFont: "default",
  cosmetics: [],
  image: null,
} as unknown as ShoutList["items"][number]["author"];

const posted: ShoutList = {
  items: [
    {
      id: 7,
      body: "Lovely record.",
      createdAt: 1_700_000_000,
      editedAt: null,
      author,
      parentId: null,
      deleted: false,
      replyCount: 2,
    },
  ],
  total: 1,
  page: 1,
  limit: 20,
  offset: 0,
  enabled: true,
  canModerate: false,
};

function render(children: Parameters<typeof renderToStaticMarkup>[0], viewer: Me | null = null, url = "/") {
  return load(
    renderToStaticMarkup(
      <AuthContext.Provider value={{ me: viewer, setMe: () => {}, refresh: () => {} }}>
        <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>
      </AuthContext.Provider>
    )
  );
}

test("a reply link selects the ancestor pages and expands the thread to the exact reply", () => {
  const root = posted.items[0]!;
  linkedPages = new Map<string, ShoutPath | ShoutList>([
    [
      "/shouts/path?type=album&id=2&limit=20&shoutId=42",
      [
        { id: 7, page: 3 },
        { id: 18, page: 2 },
        { id: 42, page: 4 },
      ],
    ],
    ["/shouts?type=album&id=2&page=3&limit=20", posted],
    ["/shouts?type=album&id=2&parentId=7&page=2&limit=10", { ...posted, items: [{ ...root, id: 18, parentId: 7 }] }],
    [
      "/shouts?type=album&id=2&parentId=18&page=4&limit=10",
      {
        ...posted,
        items: [{ ...root, id: 42, parentId: 18, body: "The linked reply", replyCount: 0 }],
      },
    ],
  ]);
  try {
    const $ = render(<Shoutbox type="album" id={2} />, me, "/music/artist/album#shout-42");
    expect($("#shout-7 #shout-18 #shout-42").text()).toContain("The linked reply");
  } finally {
    linkedPages = null;
  }
});

test("a disabled wall hides the composer and says so", () => {
  wall = { data: { ...posted, items: [], total: 0, enabled: false }, error: null, loading: false };
  const $ = render(<Shoutbox type="album" id={2} />, me);
  expect($(".shoutbox").text()).toContain("This wall is turned off.");
  expect($("textarea").length).toBe(0);
  expect($(".state.empty").text()).toBe("No posts yet. Be the first.");
});

test("guests are asked to log in instead of getting a composer", () => {
  wall = { data: { ...posted, items: [], total: 0 }, error: null, loading: false };
  const $ = render(<Shoutbox type="album" id={2} />);
  expect($(".shoutbox").text()).toContain("Log in");
  expect($(".shoutbox a[href='/login']").length).toBe(1);
  expect($("textarea").length).toBe(0);
});

test("signed-in listeners get a composer and see posts with replies", () => {
  wall = { data: posted, error: null, loading: false };
  const $ = render(<Shoutbox type="album" id={2} word="comment" />, me);
  expect($("textarea").attr("placeholder")).toBe("Leave a comment…");
  expect($("textarea").attr("aria-label")).toBe("Your comment");
  const labels = $("button")
    .map((_, b) => $(b).text().trim())
    .get();
  expect(labels).toContain("Comment");
  expect(labels).toContain("Show replies (2)");
  expect($(".shout-thread").text()).toContain("Lovely record.");
  expect($(".shout-thread a.strong").attr("href")).toBe("/user/listener");
});

test("paging controls respect the first and last page", () => {
  wall = { data: { ...posted, total: 45 }, error: null, loading: false };
  const $ = render(<Shoutbox type="album" id={2} limit={20} />, me);
  const labels = $("button")
    .map((_, b) => $(b).text().trim())
    .get();
  expect(labels).toContain("Newer");
  expect(labels).toContain("Older");
  expect(
    $("button")
      .filter((_, b) => $(b).text().includes("Newer"))
      .attr("aria-disabled")
  ).toBe("true");
  expect(
    $("button")
      .filter((_, b) => $(b).text().includes("Older"))
      .attr("aria-disabled")
  ).toBeUndefined();
});

test("a forced report dialog offers reasons and details", () => {
  wall = { data: posted, error: null, loading: false };
  const $ = render(<ReportButton type="shout" id={7} open onClose={() => {}} />, me);
  expect($("dialog").text()).toContain("Report to moderators");
  expect($("dialog").text()).toContain("Reason");
  expect($("dialog").text()).toContain("Additional details");
  expect($("dialog textarea").attr("maxlength")).toBe("1000");
  expect($("dialog").text()).toContain("Submit report");
});

test("guests cannot report and dm reports explain the context", () => {
  expect(render(<ReportButton type="shout" id={7} open />)("dialog").length).toBe(0);
  const $ = render(<ReportButton type="dm" id={3} open />, me);
  expect($("dialog").text()).toContain("report");
  expect($("dialog").text()).toContain("Reason");
});

import { expect, test } from "bun:test";
import type { DmGroup, DmUser } from "../../../shared/dm";
import { installBrowserStubs, renderPage } from "../test-utils";

installBrowserStubs();
const { GroupAvatar } = await import("./avatar");

const alice: DmUser = { id: 1, username: "alice", realname: "Alice", image: "alice.jpg" };
const bob: DmUser = { id: 2, username: "bob", realname: "Bob", image: "bob.jpg" };
const carol: DmUser = { id: 3, username: "carol", realname: "Carol", image: "carol.jpg" };
const me: DmUser = { id: 9, username: "me", realname: "Me", image: null };
const group = (members: DmUser[]): DmGroup => ({
  id: 1,
  title: "Group",
  owner: 9,
  members,
  last: null,
  at: 0,
  unread: 0,
  muted: false,
});

test("shows the two other members as a stacked group avatar", () => {
  const $ = renderPage(<GroupAvatar g={group([me, alice, bob])} myId={me.id} size={64} />, { player: false });
  expect($("span.dm-group-avatar").length).toBe(1);
  expect($("span.dm-group-avatar").attr("aria-hidden")).toBe("true");
  expect($("span.dm-group-avatar").attr("style")).toContain("width:64px");
  expect($("span.dm-group-avatar > span.avatar").length).toBe(2);
  expect($("span.avatar").first().attr("style")).toContain("width:44px");
  expect(
    $("img")
      .map((_, img) => $(img).attr("src"))
      .get()
  ).toEqual(["/api/image/alice.jpg?s=small", "/api/image/bob.jpg?s=small"]);
});

test("falls back to a single avatar for a direct conversation", () => {
  const $ = renderPage(<GroupAvatar g={group([me, alice])} myId={me.id} size={64} />, { player: false });
  expect($("span.dm-group-avatar").length).toBe(0);
  expect($("span.avatar").length).toBe(1);
  expect($("span.avatar").attr("style")).toContain("width:64px");
  expect($("img").attr("src")).toBe("/api/image/alice.jpg?s=small");
});

test("still shows one avatar when the group only lists the viewer", () => {
  const $ = renderPage(<GroupAvatar g={group([me])} myId={me.id} size={40} />, { player: false });
  expect($("span.dm-group-avatar").length).toBe(0);
  expect($("span.avatar").length).toBe(1);
  expect($("img").length).toBe(0);
});

test("ignores members past the first two other people", () => {
  const $ = renderPage(<GroupAvatar g={group([me, alice, bob, carol])} myId={me.id} size={64} />, {
    player: false,
  });
  const sources = $("img")
    .map((_, img) => $(img).attr("src"))
    .get();
  expect(sources).toContain("/api/image/alice.jpg?s=small");
  expect(sources).toContain("/api/image/bob.jpg?s=small");
  expect(sources).not.toContain("/api/image/carol.jpg?s=small");
});

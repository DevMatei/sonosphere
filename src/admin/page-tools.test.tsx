import { expect, mock, test } from "bun:test";
import { load } from "cheerio";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import * as realRouter from "react-router-dom";
import { albumUrl, artistUrl, trackUrl } from "../../shared/paths";
import type { Role } from "../../shared/site";
import * as real from "../lib";

const auth: { me: { admin?: boolean; role: Role; username: string } | null } = { me: null };
const nav: string[] = [];

mock.module("../lib", () => ({
  ...real,
  useAuth: () => ({ me: auth.me, setMe: () => {}, refresh: () => {} }),
}));

mock.module("react-router-dom", () => ({
  ...realRouter,
  useNavigate: () => (to: string) => nav.push(to),
}));

mock.module("./catalogue/dialogs", () => ({
  DetailsDialog: (props: { kind: string; item: { name: string } }) => (
    <div data-dialog="details" data-kind={props.kind}>
      {props.item.name}
    </div>
  ),
  RenameDialog: (props: { kind: string; item: { name: string } }) => (
    <div data-dialog="rename" data-kind={props.kind}>
      {props.item.name}
    </div>
  ),
  TracklistDialog: () => <div data-dialog="tracklist" />,
}));

const { AdminDialog, AdminItems, TracklistTool } = await import("./page-tools");

const item = { id: 9, name: "Blue", artist: "Joni" };

function render(children: ReactNode) {
  return load(renderToStaticMarkup(<MemoryRouter>{children}</MemoryRouter>));
}

test("admin-only menu offers both catalogue edits", () => {
  auth.me = { username: "root", role: "admin", admin: true };
  const $ = render(<AdminItems pick={() => {}} />);
  expect($('[role="menuitem"]').length).toBe(2);
  expect($("body").text()).toContain("Edit details");
  expect($("body").text()).toContain("Rename");
});

test.each([
  { role: "moderator" as Role, admin: true },
  { role: "user" as Role, admin: false },
])("non-admin roles get no menu ($role)", ({ role, admin }) => {
  auth.me = { username: "staff", role, admin };
  const $ = render(<AdminItems pick={() => {}} />);
  expect($("body").text()).toBe("");
});

test("the dialog chooses details or rename for the item kind", () => {
  const details = render(<AdminDialog kind="album" item={item} edit="details" close={() => {}} onDone={() => {}} />);
  expect(details('[data-dialog="details"]').attr("data-kind")).toBe("album");
  expect(details("[data-dialog]").text()).toBe("Blue");

  const rename = render(<AdminDialog kind="track" item={item} edit="rename" close={() => {}} onDone={() => {}} />);
  expect(rename('[data-dialog="rename"]').attr("data-kind")).toBe("track");
});

test("saving details closes without navigating", () => {
  nav.length = 0;
  const closed: string[] = [];
  const done: string[] = [];
  const element = AdminDialog({
    kind: "artist",
    item,
    edit: "details",
    close: () => closed.push("closed"),
    onDone: () => done.push("done"),
  });
  element.props.done("Saved");
  expect(closed).toEqual(["closed"]);
  expect(done).toEqual(["done"]);
  expect(nav).toEqual([]);
});

test.each([
  { kind: "artist" as const, expected: artistUrl("New Blue") },
  { kind: "album" as const, expected: albumUrl("Joni", "New Blue") },
  { kind: "track" as const, expected: trackUrl("Joni", "New Blue") },
])("a rename closes and navigates to the renamed $kind", ({ kind, expected }) => {
  nav.length = 0;
  const closed: string[] = [];
  const element = AdminDialog({ kind, item, edit: "rename", close: () => closed.push("closed"), onDone: () => {} });
  element.props.done("Renamed", "New Blue");
  expect(closed).toEqual(["closed"]);
  expect(nav).toEqual([expected]);
});

test("the tracklist tool is only rendered for admins", () => {
  auth.me = { username: "root", role: "admin", admin: true };
  const admin = render(<TracklistTool item={item} onDone={() => {}} />);
  expect(admin("button").text()).toContain("Edit");
  expect(admin("[data-dialog]").length).toBe(0);

  auth.me = { username: "staff", role: "moderator", admin: true };
  const moderator = render(<TracklistTool item={item} onDone={() => {}} />);
  expect(moderator("body").text()).toBe("");
});

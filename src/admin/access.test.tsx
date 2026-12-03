import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "cheerio";
import type { AccessOverview } from "../../shared/access";

const data: AccessOverview = {
  permissions: ["users.read", "users.ban"],
  roles: [
    { id: 1, name: "Default", system: "default", permissions: [], inherits: [] },
    { id: 2, name: "Reviewers", system: null, permissions: ["users.read"], inherits: [1] },
  ],
};

mock.module("../lib", () => ({
  useApi: () => ({ data, error: null, loading: false, reload: () => {} }),
  invalidateMatching: () => {},
  api: async () => ({}),
  qs: () => "",
  imageUrl: () => "",
  ago: () => "",
  num: (value: number) => String(value),
  dateTime: () => "",
  userUrl: (name: string) => `/user/${name}`,
  periods: () => [],
  useParam: () => ["", () => {}],
}));

const { AccessSettings } = await import("./access");
const { AccessProvenance } = await import("./access-provenance");

test("access controls show grouped permissions with protected built-in deletion", () => {
  const $ = load(renderToStaticMarkup(<AccessSettings />));
  expect($("h2").text()).toBe("Roles and permissions");
  expect(
    $("h3")
      .map((_, heading) => $(heading).text())
      .get()
  ).toEqual(["Roles", "User access"]);
  expect($("details")).toHaveLength(2);
  expect($("details").first().text()).toContain("Every account inherits this role.");
  expect($("button[aria-expanded='false']").filter((_, button) => $(button).text() === "View members")).toHaveLength(1);
  expect($("details").first().text()).not.toContain("Delete role");
  expect($("details").last().text()).toContain("Delete role");
  expect($("details").last().find("input[type=checkbox]:checked")).toHaveLength(1);
  expect($("details").last().find("h4").text()).toBe("Reviewers");
  expect($("details").last().find("fieldset:has(> legend:contains(Permissions)) .access-perm input")).toHaveLength(2);
});

test("permission provenance shows denied inherited grants alongside the deciding override", () => {
  const roles = [...data.roles, { id: 3, name: "Senior reviewers", system: null, permissions: [], inherits: [2] }];
  const $ = load(
    renderToStaticMarkup(
      <AccessProvenance
        roles={roles}
        assigned={[3]}
        overrides={[{ permission: "users.read", allow: false }]}
        owner={false}
      />
    )
  );
  const row = $("li:contains(Assigned role: Senior reviewers inherits Reviewers)");
  expect(row).toHaveLength(1);
  expect(row.text()).toContain("Not granted");
  expect(row.text()).toContain("User override: deny");
});

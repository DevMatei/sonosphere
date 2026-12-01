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
  api: async () => ({}),
  imageUrl: () => "",
  ago: () => "",
  num: (value: number) => String(value),
  dateTime: () => "",
  userUrl: (name: string) => `/user/${name}`,
  periods: () => [],
  useParam: () => ["", () => {}],
}));

const { AccessSettings } = await import("./access");

test("access controls show role inheritance and permissions with protected built-in deletion", () => {
  const $ = load(renderToStaticMarkup(<AccessSettings />));
  expect($("h2").text()).toBe("Roles and permissions");
  expect(
    $("h3")
      .map((_, heading) => $(heading).text())
      .get()
  ).toEqual(["Roles", "User access"]);
  expect($("details")).toHaveLength(2);
  expect($("details").first().text()).not.toContain("Delete role");
  expect($("details").last().text()).toContain("Delete role");
  expect($("details").last().find("input[type=checkbox]:checked")).toHaveLength(2);
  expect($("details").last().find("h4").text()).toBe("Reviewers");
  expect($("details").last().find("fieldset:has(> legend:contains(Permissions)) .access-grid input")).toHaveLength(2);
});

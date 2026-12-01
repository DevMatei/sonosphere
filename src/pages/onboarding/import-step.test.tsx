import "../../test-i18n";
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ImportJob } from "../../../shared/imports";
import { t } from "../../i18n";
import * as importPage from "../import";

const actualImport = { ...importPage };
let job: ImportJob | null | undefined;
const setJob = mock();

mock.module("../import", () => ({
  ...actualImport,
  useImportJob: () => [job, setJob, null] as const,
}));
afterAll(() => {
  mock.module("../import", () => actualImport);
});

const { default: ImportStep } = await import("./import-step");

const running: ImportJob = {
  id: 7,
  kind: "scrobbles",
  status: "running",
  lastfmUser: null,
  phase: "scrobbles",
  total: 200,
  done: 50,
  accepted: 50,
  error: null,
  createdAt: 1700000000,
  updatedAt: 1700000100,
};

function render(visible = true) {
  return load(
    renderToStaticMarkup(
      <MemoryRouter>
        <ImportStep visible={visible} leaving={false} onStart={() => {}} onNext={() => {}} />
      </MemoryRouter>
    )
  );
}

beforeEach(() => {
  job = undefined;
});

test("disables the import form while the current job is unknown", () => {
  const $ = render();
  expect($(".ob-title").text()).toBe(t("onboarding.importTitle"));
  expect($("input[placeholder='" + t("onboarding.lastfmUsername") + "']").attr("aria-disabled")).toBe("true");
  expect(
    $("button")
      .filter((_, el) => $(el).text().includes(t("onboarding.importAction")))
      .attr("aria-disabled")
  ).toBe("true");
  expect(
    $("button")
      .filter((_, el) => $(el).text().includes(t("onboarding.chooseFile")))
      .attr("aria-disabled")
  ).toBe("true");
});

test("lets the listener start an import once no job is running", () => {
  job = { ...running, status: "done" };
  const $ = render();
  expect($("input[placeholder='" + t("onboarding.lastfmUsername") + "']").attr("aria-disabled")).toBeUndefined();
  expect(
    $("button")
      .filter((_, el) => $(el).text().includes(t("onboarding.chooseFile")))
      .attr("aria-disabled")
  ).toBeUndefined();
  expect(
    $("button")
      .filter((_, el) => $(el).text().includes(t("onboarding.importAction")))
      .attr("aria-disabled")
  ).toBe("true");
  expect(
    $("button")
      .filter((_, el) => $(el).text().includes(t("onboarding.later")))
      .attr("aria-disabled")
  ).toBeUndefined();
});

test("reports a finished import outside the form stage", () => {
  job = { ...running, status: "done", done: 200, accepted: 195 };
  const $ = render(false);
  expect($("[role=status] .ob-eyebrow").text()).toBe(t("onboarding.importFinished"));
  expect($("[role=status]").text()).toContain("195");
  expect($(".ob-bar-fill").length).toBe(0);
  expect($(".ob-import").length).toBe(0);
  expect($(".ob-title").length).toBe(0);
});

test("shows progress for a running import", () => {
  job = running;
  const $ = render(false);
  expect($("[role=status] .ob-eyebrow").text()).toBe(t("onboarding.importing"));
  expect($("[role=status] b").text()).toContain("50");
  expect($("[role=status] b").text()).toContain("200");
  expect($(".ob-bar-fill").attr("style")).toBe("width:25%");
});

test("renders nothing when no import is active or finished", () => {
  expect(render(false).text()).toBe("");
});

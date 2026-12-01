import { expect, test } from "bun:test";
import { load } from "cheerio";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { t } from "../i18n";
import type { ImportJob } from "../../shared/imports";
import { active, ImportPage, ImportReading, ImportUploadRecovery } from "./import";
import { canImportFile, FilePreview } from "../ui/import-file-preview";

const job = (status: ImportJob["status"]) => ({ status }) as ImportJob;

test("recognises every active import status", () => {
  expect(active(undefined)).toBe(false);
  expect(active(null)).toBe(false);
  expect(active(job("done"))).toBe(false);
  expect(active(job("failed"))).toBe(false);
  expect(active(job("cancelled"))).toBe(false);
  expect(active(job("uploading"))).toBe(true);
  expect(active(job("queued"))).toBe(true);
  expect(active(job("running"))).toBe(true);
});

test("renders both import sources while the current job is loading", () => {
  const $ = load(
    renderToStaticMarkup(
      <MemoryRouter initialEntries={["/import"]}>
        <ImportPage />
      </MemoryRouter>
    )
  );
  expect($("h1").text()).toBe(t("player.importTitle"));
  expect($("section").filter((_, el) => $(el).text().includes(t("player.importFromLastfm"))).length).toBe(1);
  expect($("section").filter((_, el) => $(el).text().includes(t("player.importFile"))).length).toBe(1);
  expect($("input[type=file]").length).toBe(1);
  expect($("a[download='sample-scrobbles.csv']").text()).toBe(t("player.importCsvDownloadSample"));
  expect($("fieldset").attr("disabled")).toBeDefined();
  expect($("form.import-row input").attr("aria-disabled")).toBe("true");
});

test("shows missing timestamps and requires eligible plays for scrobbles only", () => {
  const preview = {
    kind: "scrobbles" as const,
    total: 1,
    sample: [{ artist: "Artist", album: "Album", track: "Track" }],
    dates: { missing: 1, outside: 0 },
  };
  const $ = load(
    renderToStaticMarkup(
      <FilePreview preview={preview} kind="scrobbles" busy={false} onUpdate={() => {}} onDirty={() => {}} />
    )
  );
  expect($("[role=status]").text()).toBe(t("player.importNoEligibleRows"));
  expect($(".c-time").text()).toBe("");
  expect(canImportFile(preview, "scrobbles")).toBe(false);
  expect(canImportFile(preview, "loved")).toBe(true);
});

test("announces the reading state", () => {
  const $ = load(renderToStaticMarkup(<ImportReading />));
  expect($("[role=status]").text()).toBe(t("player.readingImportFile"));
});

test.each([true, false])("only offers resume when the upload is complete (%p)", (ready) => {
  const $ = load(
    renderToStaticMarkup(<ImportUploadRecovery job={job("uploading")} ready={ready} onChange={() => {}} />)
  );
  const what = t("player.sourceFile");
  expect($("[role=status]").text()).toBe(t(ready ? "player.uploadReady" : "player.uploadRestartFile", { what }));
  expect(
    $("button")
      .toArray()
      .map((button) => $(button).text())
  ).toEqual(ready ? [t("player.resumeImport"), t("player.cancelImport")] : [t("player.cancelImport")]);
});

import { useState } from "react";
import {
  CSV_OFFSET,
  CSV_PREVIEW_COLUMNS,
  type CsvMapping,
  type CsvOptions,
  type ImportPreview,
} from "../../shared/import-worker";
import { t } from "../i18n";
import { Button, Input, Select } from "../kit";
import { dateTime, num } from "../lib";

const fields = {
  artist: "player.importCsvArtist",
  track: "player.importCsvTrack",
  album: "player.importCsvAlbum",
  timestamp: "player.importCsvTimestamp",
} as const;

export function canImportFile(preview: ImportPreview, kind: ImportPreview["kind"]) {
  if (!preview.total || preview.csv?.mappingValid === false) return false;
  if (kind === "loved" || !preview.dates) return true;
  const { missing, outside } = preview.dates;
  if (kind === "scrobbles") return !!preview.dates.earliest;
  return preview.total > missing + outside;
}

export function FilePreview({
  preview,
  kind,
  busy,
  onUpdate,
  onDirty,
}: {
  preview: ImportPreview;
  kind: ImportPreview["kind"];
  busy: boolean;
  onUpdate: (settings: CsvOptions) => void;
  onDirty: (dirty: boolean) => void;
}) {
  const { csv, dates } = preview;
  const [draft, setDraft] = useState(csv?.options);
  const dirty = JSON.stringify(draft) !== JSON.stringify(csv?.options);
  const change = (settings: CsvOptions) => {
    setDraft(settings);
    onDirty(JSON.stringify(settings) !== JSON.stringify(csv?.options));
  };
  const validOffset = !draft || CSV_OFFSET.test(draft.offset);
  const columns = Array.from({ length: Math.min(csv?.columnCount ?? 0, CSV_PREVIEW_COLUMNS) }, (_, index) => index);
  const columnLabel = (index: number) => t("player.importCsvColumn", { number: num(index + 1) });
  const columnOptions: [string, string][] = [["-1", t("player.importCsvUnassigned")]];
  for (const index of columns) {
    const name = draft?.header && csv?.rawSample[0]?.[index];
    columnOptions.push([String(index), name ? `${columnLabel(index)}: ${name}` : columnLabel(index)]);
  }
  const showDates = dates && kind !== "loved";

  return (
    <>
      {csv && draft && (
        <details open={!csv.mappingValid || !canImportFile(preview, kind) || undefined}>
          <summary>{t("player.importCsvSettings", { offset: csv.options.offset })}</summary>
          <label>
            <Input
              type="checkbox"
              aria-label={t("player.importCsvHeader")}
              checked={draft.header}
              disabled={busy}
              onChange={(event) => change({ ...draft, header: event.target.checked })}
            />{" "}
            {t("player.importCsvHeader")}
          </label>
          <div className="my-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(Object.keys(fields) as (keyof CsvMapping)[]).map((field) => {
              const index = draft.mapping[field];
              const selected = index < csv.columnCount ? index : -1;
              const options: [string, string][] =
                selected >= columns.length
                  ? [...columnOptions, [String(selected), columnLabel(selected)]]
                  : columnOptions;
              const label = t(fields[field]);
              return (
                <div className="grid min-w-0 gap-1" key={field}>
                  <span aria-hidden="true">{label}</span>
                  <Select
                    label={label}
                    value={String(selected)}
                    options={options}
                    disabled={busy}
                    onChange={(value) => change({ ...draft, mapping: { ...draft.mapping, [field]: Number(value) } })}
                  />
                </div>
              );
            })}
          </div>
          {csv.columnCount > columns.length && (
            <p>{t("player.importCsvColumnsLimited", { count: num(columns.length) })}</p>
          )}
          <label>
            {t("player.importCsvOffset")}
            <Input
              value={draft.offset}
              aria-label={t("player.importCsvOffset")}
              maxLength={6}
              disabled={busy}
              onChange={(event) => change({ ...draft, offset: event.target.value })}
            />
          </label>
          <p className="muted small">{t("player.importCsvOffsetHint")}</p>
          {!validOffset && (
            <p className="form-error" role="alert">
              {t("player.importCsvInvalidOffset")}
            </p>
          )}
          <div className="my-2 overflow-x-auto">
            <table className="chartlist compact">
              <caption>{t("player.importCsvRaw")}</caption>
              <thead>
                <tr>
                  {columns.map((index) => (
                    <th key={index} scope="col">
                      {columnLabel(index)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {csv.rawSample.map((row, index) => (
                  <tr key={index}>
                    {columns.map((col) => (
                      <td key={col}>{row[col]}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Button
            kind="btn ghost small"
            type="button"
            disabled={busy || !dirty || !validOffset}
            onClick={() => onUpdate(draft)}
          >
            {t("player.importCsvUpdate")}
          </Button>
        </details>
      )}
      {csv && !csv.mappingValid && <p role="alert">{t("player.importCsvMappingError")}</p>}
      {!!csv?.missingNames && <p>{t("player.importCsvMissingNames", { count: num(csv.missingNames) })}</p>}
      {showDates && dates.earliest !== undefined && dates.latest !== undefined && (
        <p>
          {t("player.importDateRange", {
            zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            first: dateTime(dates.earliest),
            last: dateTime(dates.latest),
          })}
        </p>
      )}
      {showDates && dates.missing > 0 && <p>{t("player.importDatesMissing", { count: num(dates.missing) })}</p>}
      {showDates && dates.outside > 0 && <p>{t("player.importDatesOutside", { count: num(dates.outside) })}</p>}
      {!canImportFile(preview, kind) && <p role="status">{t("player.importNoEligibleRows")}</p>}
      {preview.sample.length > 0 && (
        <table className="chartlist compact">
          <tbody>
            {preview.sample.map((row, index) => (
              <tr key={index}>
                <td className="c-name">
                  <span className="strong">{row.track}</span>
                  <span className="muted">
                    {row.artist}
                    {row.album && ` · ${row.album}`}
                  </span>
                </td>
                {kind !== "loved" && (
                  <td className="c-time">
                    {row.timestamp && Number.isFinite(row.timestamp * 1000) ? dateTime(row.timestamp) : ""}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

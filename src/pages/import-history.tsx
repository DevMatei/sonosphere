import { useEffect, useState } from "react";
import type { ImportHistory, ImportJob, ImportReceipt } from "../../shared/imports";
import { t } from "../i18n";
import { Button } from "../kit";
import { api, date, dateTime, num } from "../lib";
import { Section } from "../ui/base";

export function importSource(job: Pick<ImportJob, "kind" | "lastfmUser"> & { source?: ImportReceipt["source"] }) {
  if (job.lastfmUser) return t("player.sourceLastfm", { user: job.lastfmUser });
  if (job.source === "spotify") return t("player.sourceSpotify");
  if (job.kind === "listenbrainz") return t("player.sourceListenBrainz");
  if (job.kind === "loved") return t("player.sourceLoved");
  return t("player.sourceFile");
}

function Receipt({ receipt }: { receipt: ImportReceipt }) {
  const { id, status, createdAt, added, duplicates, rejected, downloadable, from, to } = receipt;
  const first = from === null ? null : date(from);
  const last = to === null ? null : date(to);
  return (
    <li className="border-b border-site-line py-3">
      <b className="capitalize">{importSource(receipt)}</b>
      <p className="muted small">
        {dateTime(createdAt)} ·{" "}
        {status === "done"
          ? t("player.receiptDone")
          : status === "failed"
            ? t("player.receiptFailed")
            : t("player.receiptCancelled")}
      </p>
      {first && last && (
        <p>{t("player.receiptDates", { dates: first === last ? first : t("player.receiptRange", { first, last }) })}</p>
      )}
      <p className="tabular-nums">
        {duplicates === null || rejected === null
          ? t("player.receiptAdded", { added: num(added) })
          : t("player.receiptCounts", { added: num(added), duplicates: num(duplicates), rejected: num(rejected) })}
      </p>
      {downloadable > 0 && (
        <a href={`/api/import/${id}/rejected`} download>
          {t("player.receiptDownload", { count: downloadable })}
        </a>
      )}
    </li>
  );
}

export function ImportHistorySection({ job }: { job: ImportJob | null | undefined }) {
  const [history, setHistory] = useState<ImportHistory>();
  const [page, setPage] = useState<{ before: number; terminalId: number | null }>();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const terminalId = job && ["done", "failed", "cancelled"].includes(job.status) ? job.id : null;
  const cursor = page?.terminalId === terminalId ? page?.before : undefined;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    api<ImportHistory>(`/import/history${cursor ? `?before=${cursor}` : ""}`, { signal: controller.signal }).then(
      (result) => {
        if (controller.signal.aborted) return;
        setHistory((previous) =>
          cursor && previous ? { receipts: [...previous.receipts, ...result.receipts], next: result.next } : result
        );
        setLoading(false);
      },
      () => {
        if (controller.signal.aborted) return;
        setFailed(true);
        setLoading(false);
      }
    );
    return () => controller.abort();
  }, [terminalId, cursor, attempt]);

  return (
    <Section title={t("player.importHistory")}>
      {history?.receipts.length ? (
        <ul>
          {history.receipts.map((receipt) => (
            <Receipt key={receipt.id} receipt={receipt} />
          ))}
        </ul>
      ) : null}
      {history && !history.receipts.length && <p className="muted">{t("player.importHistoryEmpty")}</p>}
      {loading && (
        <p role="status" className="muted">
          {t("player.importHistoryLoading")}
        </p>
      )}
      {failed && (
        <p role="alert" className="form-error">
          {t("player.importHistoryFailed")}{" "}
          <Button kind="link" type="button" onClick={() => setAttempt(attempt + 1)}>
            {t("common.tryAgain")}
          </Button>
        </p>
      )}
      {!loading && !failed && history?.next && (
        <Button kind="btn ghost small" type="button" onClick={() => setPage({ terminalId, before: history.next! })}>
          {t("player.importHistoryMore")}
        </Button>
      )}
    </Section>
  );
}

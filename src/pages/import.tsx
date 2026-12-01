import { useEffect, useRef, useState, type FormEvent } from "react";
import { SPOTIFY_MIN_SECONDS, type CsvOptions, type ImportPreview } from "../../shared/import-worker";
import { IMPORT_CHUNK, type ImportJob, type ImportRow, type ImportState } from "../../shared/imports";
import { Spinner } from "../icons";
import { Button, Input, Select } from "../kit";
import { CANCEL_LASTFM_DOWNLOAD, importLastfm, type LastfmKind } from "../lastfm-import";
import { api, num, TITLES, useTitle } from "../lib";
import { t, tx } from "../i18n";
import { Section, useAction } from "../ui/base";
import { canImportFile, FilePreview } from "../ui/import-file-preview";
import { ImportReadError, useImportFile } from "../use-import-file";
import { ImportHistorySection, importSource } from "./import-history";

export const active = (j: ImportJob | null | undefined) => !!j && ["uploading", "queued", "running"].includes(j.status);

// Polls every two seconds while an import is running on the server.
export function useImportJob() {
  const [job, setShown] = useState<ImportJob | null | undefined>(undefined);
  const [readyId, setReadyId] = useState<number>();
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);
  const polling = useRef(false);
  // a reply that started before a newer state was shown is dropped
  const setJob = (next: ImportJob | null) => {
    seq.current++;
    setShown(next);
    setReadyId(undefined);
    setFailed(false);
  };
  const load = () => {
    if (polling.current) return;
    polling.current = true;
    const n = ++seq.current;
    api<ImportState>("/import")
      .then(
        (r) => {
          if (n !== seq.current) return;
          setShown(r.job);
          setReadyId(r.uploadReady ? r.job?.id : undefined);
          setFailed(false);
        },
        () => {
          if (n === seq.current) setFailed(true);
        }
      )
      .finally(() => {
        polling.current = false;
      });
  };
  useEffect(() => {
    load();
  }, []);
  useEffect(() => {
    if (!active(job)) return;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [job?.status, job?.id]);
  const note = failed ? (
    <p className="form-error" role="alert">
      {t("player.importStatusFailed")}{" "}
      <Button kind="link" type="button" onClick={load}>
        {t("common.tryAgain")}
      </Button>
    </p>
  ) : null;
  return [job, setJob, note, readyId === job?.id && readyId !== undefined, load] as const;
}

const countOf = (loved: boolean, count: number) => t(loved ? "player.lovedCount" : "player.scrobbleCount", { count });

function uploadDelay(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function uploadChunk(path: string, n: number, rows: ImportRow[], signal: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      await api(path, { body: { n, rows }, signal });
      return;
    } catch (error) {
      signal.throwIfAborted();
      const status = (error as { status?: number }).status;
      const retryable = status === undefined || status === 408 || status === 429 || status >= 500;
      if (attempt === 2 || !retryable) throw error;
      await uploadDelay(250 * 2 ** attempt, signal);
    }
  }
}

async function uploadChunks(
  path: string,
  total: number,
  readChunk: (n: number) => Promise<ImportRow[]>,
  signal: AbortSignal,
  onProgress: (done: number) => void
) {
  const chunks = Math.ceil(total / IMPORT_CHUNK);
  let next = 0;
  let done = 0;
  let stopped = false;
  let reading = Promise.resolve();

  async function worker() {
    try {
      while (!stopped && next < chunks) {
        const n = next++;
        const pending = reading.then(() => {
          signal.throwIfAborted();
          return readChunk(n);
        });
        reading = pending.then(
          () => undefined,
          () => {
            stopped = true;
          }
        );
        const chunk = await pending;
        signal.throwIfAborted();
        if (stopped) return;
        await uploadChunk(path, n, chunk, signal);
        signal.throwIfAborted();
        done += chunk.length;
        onProgress(done);
      }
    } catch (error) {
      stopped = true;
      throw error;
    }
  }

  // Drain in-flight uploads before the caller cleans up a failed job.
  const results = await Promise.allSettled(Array.from({ length: Math.min(3, chunks) }, worker));
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
}

export function ImportUploadRecovery({
  job,
  ready,
  onChange,
}: {
  job: ImportJob;
  ready: boolean;
  onChange: (job: ImportJob | null) => void;
}) {
  const action = useAction({ immediate: true });
  const recover = (resume: boolean) =>
    action.run(async () => {
      const result = resume
        ? await api<ImportState>(`/import/${job.id}/start`, { body: {} })
        : await api<ImportState>(`/import/${job.id}`, { method: "DELETE" });
      onChange(result.job);
    });
  const message = ready
    ? "player.uploadReady"
    : job.lastfmUser
      ? "player.uploadRestartLastfm"
      : "player.uploadRestartFile";
  return (
    <div className="import-progress">
      <p role="status">{t(message, { what: importSource(job) })}</p>
      {ready && (
        <Button kind="btn small" type="button" disabled={action.busy} onClick={() => recover(true)}>
          {t("player.resumeImport")}
        </Button>
      )}{" "}
      <Button kind="btn ghost small" type="button" disabled={action.busy} onClick={() => recover(false)}>
        {t("player.cancelImport")}
      </Button>
      {action.note}
    </div>
  );
}

function ImportProgress({ job, onCancel }: { job: ImportJob; onCancel: () => void }) {
  const what = importSource(job);
  const pct = job.total ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0;
  const skipped = job.done - job.accepted;
  const items = countOf(job.kind === "loved", job.accepted);

  if (job.status === "done") {
    return (
      <div className="import-progress" role="status">
        <p className="form-ok">
          {skipped > 0
            ? t("player.importDoneSkipped", { items, what, skipped: num(skipped) })
            : t("player.importDone", { items, what })}
        </p>
      </div>
    );
  }
  if (job.status === "failed") {
    return (
      <div className="import-progress" role="status">
        <p className="form-error">
          {job.accepted > 0
            ? t("player.importFailedKept", { what, error: job.error ?? "", items })
            : t("player.importFailed", { what, error: job.error ?? "" })}
        </p>
      </div>
    );
  }
  if (job.status === "cancelled") {
    return (
      <div className="import-progress" role="status">
        <p className="muted">
          {job.accepted > 0 ? t("player.importCancelledAfter", { what, items }) : t("player.importCancelled", { what })}
        </p>
      </div>
    );
  }

  if (job.status === "uploading") {
    return (
      <div className="import-progress">
        <p>{t("player.uploadPending")}</p>
        <Button kind="btn ghost small" type="button" onClick={onCancel}>
          {t("player.cancelImport")}
        </Button>
      </div>
    );
  }

  let heading = t("player.matching", { what });
  if (job.status === "queued") heading = t("player.waitingToStart", { what });
  else if (job.phase === "loved") heading = t("player.importingLoved", { what });
  const counts = { done: num(job.done), total: num(job.total), added: num(job.accepted) };
  let done = t("player.progressUnknown", counts);
  if (job.total) done = t(job.accepted ? "player.progressAboutAdded" : "player.progressAbout", counts);
  else if (job.accepted) done = t("player.progressUnknownAdded", counts);

  return (
    <div className="import-progress" role="status">
      <div className="import-head">
        <Spinner />
        <b>{heading}</b>
      </div>
      <div className="import-track">
        <span style={{ width: `${job.status === "queued" ? 0 : Math.max(pct, 1)}%` }} />
      </div>
      <p className="muted small">
        {done} {t("player.carriesOn")}
      </p>
      <Button kind="btn ghost small" type="button" onClick={onCancel}>
        {t("player.cancelImport")}
      </Button>
    </div>
  );
}

export function ImportPage() {
  useTitle(TITLES.import);
  const [job, setJob, statusNote, uploadReady, reloadJob] = useImportJob();
  const [username, setUsername] = useState("");
  const [kind, setKind] = useState<LastfmKind>("both");
  const [download, setDownload] = useState<{ done: number; total: number } | null>(null);
  const controller = useRef<AbortController | null>(null);
  const upload = useRef<{ id: number | null; controller: AbortController; done: Promise<void> } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const lastfm = useAction();
  const imp = useAction();
  const cancel = useAction();
  const fileImport = useImportFile();
  const sourceFile = useRef<File | null>(null);
  const [previewDirty, setPreviewDirty] = useState(false);
  const [previewVersion, setPreviewVersion] = useState(0);
  const [parsed, setParsed] = useState<ImportPreview | null>(null);
  const [fileName, setFileName] = useState("");
  const [progress, setProgress] = useState("");
  const [what, setWhat] = useState<ImportPreview["kind"]>("scrobbles");
  const fromUser = parsed?.username;
  const items = (count: number) => countOf(what === "loved", count);
  const [parsing, setParsing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const busy = job === undefined || active(job) || !!download || uploading || parsing;

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (!download && !uploading) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [!!download, uploading]);

  const fromLastfm = (event: FormEvent) => {
    event.preventDefault();
    if (busy || controller.current) return;
    lastfm.run(async () => {
      const aborter = new AbortController();
      controller.current = aborter;
      setDownload({ done: 0, total: 0 });
      try {
        const result = await importLastfm(username.trim(), kind, aborter.signal, (done, total) => {
          setDownload({ done, total });
        });
        setJob(result.job);
      } catch (error) {
        reloadJob();
        if (!aborter.signal.aborted) throw error;
      } finally {
        controller.current = null;
        setDownload(null);
      }
    });
  };

  const pick = (file?: File, csv?: CsvOptions) => {
    if (!file || busy) return;
    setParsing(true);
    imp
      .run(async () => {
        setFileName(file.name);
        if (!csv) {
          sourceFile.current = null;
          setParsed(null);
          setPreviewDirty(false);
        }
        setProgress("");
        try {
          const data = await fileImport.read(file, csv);
          sourceFile.current = file;
          if (!csv) setWhat(data.kind);
          setPreviewDirty(false);
          setPreviewVersion((value) => value + 1);
          setParsed(data);
        } catch (error) {
          if (!csv && fileInput.current) fileInput.current.value = "";
          throw error;
        }
      })
      .finally(() => setParsing(false));
  };

  // Rows go up in chunks; once all are there the server takes over and the page can be closed.
  const runImport = () => {
    if (!parsed || busy || upload.current || previewDirty || !canImportFile(parsed, what)) return;
    const aborter = new AbortController();
    const { signal } = aborter;
    setProgress("");
    setUploading(true);
    const done = imp
      .run(async () => {
        const { total } = parsed;
        try {
          const { job: created } = await api<ImportState>("/import", {
            body: { kind: what, total, ...(parsed.spotify && { source: "spotify" }) },
          });
          if (!created) throw new Error(t("player.uploadFailed"));
          upload.current!.id = created.id;
          setJob(created);
          await uploadChunks(`/import/${created.id}/chunk`, total, fileImport.chunk, signal, (done) => {
            setProgress(t("player.uploadingOf", { done: num(done), total: num(total) }));
          });
          signal.throwIfAborted();
          const started = await api<ImportState>(`/import/${created.id}/start`, { body: {}, signal });
          signal.throwIfAborted();
          setJob(started.job);
          fileImport.clear();
          sourceFile.current = null;
          setParsed(null);
          setProgress("");
          if (fileInput.current) fileInput.current.value = "";
        } catch (error) {
          if (signal.aborted) return;
          reloadJob();
          if (error instanceof ImportReadError) {
            sourceFile.current = null;
            setParsed(null);
            setProgress("");
            if (fileInput.current) fileInput.current.value = "";
          }
          throw error;
        }
      })
      .finally(() => {
        upload.current = null;
        setUploading(false);
      });
    upload.current = { id: null, controller: aborter, done };
  };

  return (
    <div className="wrap page">
      <div className="mx-auto max-w-[700px]">
        <h1 className="page-title">{t("player.importTitle")}</h1>
        <div className="import-status">
          {statusNote}
          {job?.status === "uploading" && !uploading && !download ? (
            <ImportUploadRecovery job={job} ready={uploadReady} onChange={setJob} />
          ) : (
            job &&
            !download && (
              <ImportProgress
                job={job}
                onCancel={() =>
                  cancel.run(async () => {
                    const pending = upload.current;
                    if (pending?.id === job.id) {
                      pending.controller.abort();
                      await pending.done;
                    }
                    const result = await api<ImportState>(`/import/${job.id}`, { method: "DELETE" });
                    setJob(result.job);
                  })
                }
              />
            )
          )}
          {cancel.note}
        </div>
        <Section title={t("player.importFromLastfm")}>
          <div className="card form">
            <form className="import-row" onSubmit={fromLastfm}>
              <label>
                {t("player.lastfmUsername")}
                <Input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="off"
                  required
                  maxLength={31}
                  disabled={busy}
                />
              </label>
              <Select
                label={t("player.whatToImport")}
                disabled={busy}
                value={kind}
                onChange={(value) => setKind(value === "loved" || value === "scrobbles" ? value : "both")}
                options={[
                  ["both", t("player.scrobblesAndLoved")],
                  ["scrobbles", t("player.scrobblesOnly")],
                  ["loved", t("player.lovedOnly")],
                ]}
              />
              <Button kind="btn" disabled={busy || !username.trim()}>
                {t("player.importFromLastfm")}
              </Button>
            </form>
            {download && (
              <div className="import-progress">
                <p>{t("player.keepTabOpen")}</p>
                <p role="status" className="tabular-nums">
                  {download.total
                    ? t("player.downloaded", { done: num(download.done), total: num(download.total) })
                    : t("player.connectingLastfm")}
                </p>
                {download.total > 0 && (
                  <progress
                    className="w-full accent-site-accent"
                    aria-label={t("player.lastfmDownloadProgress")}
                    value={download.done}
                    max={download.total}
                  />
                )}
                <Button
                  kind="btn ghost small"
                  type="button"
                  onClick={() => controller.current?.abort(CANCEL_LASTFM_DOWNLOAD)}
                >
                  {t("player.cancelDownload")}
                </Button>
              </div>
            )}
            {lastfm.note}
          </div>
        </Section>
        <Section title={t("player.importFile")}>
          <fieldset className="card form" disabled={busy}>
            <p>
              {tx("player.fileIntro", {
                artist: <code>artist</code>,
                album: <code>album</code>,
                track: <code>track</code>,
                timestamp: <code>timestamp</code>,
              })}
            </p>
            <a
              href="data:text/csv;charset=utf-8,artist%2Calbum%2Ctrack%2Ctimestamp%0AExample%20Artist%2CExample%20Album%2CExample%20Track%2C2024-01-02T12%3A34%3A56Z%0A"
              download="sample-scrobbles.csv"
            >
              {t("player.importCsvDownloadSample")}
            </a>
            <p>{t("player.spotifyFileIntro", { count: SPOTIFY_MIN_SECONDS })}</p>
            <div className="import-row">
              <label>
                {t("player.file")}
                <Input
                  ref={fileInput}
                  type="file"
                  accept=".csv,.json,.zip,text/csv,application/json,application/zip,application/x-zip-compressed"
                  onChange={(e) => pick(e.target.files?.[0])}
                />
              </label>
              <Select
                label={t("player.whatFileContains")}
                disabled={busy || parsed?.spotify}
                value={what}
                onChange={(value) =>
                  setWhat(value === "loved" ? "loved" : value === "listenbrainz" ? "listenbrainz" : "scrobbles")
                }
                options={[
                  ["scrobbles", t("player.scrobbles")],
                  ["loved", t("player.lovedTracks")],
                  ["listenbrainz", t("player.listenBrainzExport")],
                ]}
              />
            </div>
            {parsing && <ImportReading />}
            {parsed && (
              <>
                <p>
                  {tx(fromUser ? "player.foundFromUser" : "player.found", {
                    items: <b>{items(parsed.total)}</b>,
                    file: fileName,
                    user: fromUser ?? "",
                  })}
                </p>
                <FilePreview
                  key={previewVersion}
                  preview={parsed}
                  kind={what}
                  busy={busy}
                  onUpdate={(settings) => pick(sourceFile.current ?? undefined, settings)}
                  onDirty={setPreviewDirty}
                />
                <Button
                  kind="btn"
                  type="button"
                  loading={uploading}
                  disabled={busy || previewDirty || !canImportFile(parsed, what)}
                  onClick={runImport}
                >
                  {t("player.importItems", { items: items(parsed.total) })}
                </Button>
              </>
            )}

            {imp.note}
          </fieldset>
          {uploading && (
            <div className="import-progress" role="status" aria-label={t("player.uploading")}>
              <p className="tabular-nums">{progress || t("player.uploading")}</p>
              <p className="muted small">{t("player.keepPageOpen")}</p>
            </div>
          )}
        </Section>
        <ImportHistorySection job={job} />
      </div>
    </div>
  );
}

export function ImportReading() {
  return (
    <div role="status" className="import-head">
      <Spinner />
      <span>{t("player.readingImportFile")}</span>
    </div>
  );
}

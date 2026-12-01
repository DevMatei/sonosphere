import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { PLAYLIST_CSV_BYTES, type PlaylistCsvPreview, type PlaylistCsvRow } from "../../shared/playlist-csv";
import type { PlaylistCreated } from "../../shared/playlists";
import { t } from "../i18n";
import { Button, Input, Modal } from "../kit";
import { api } from "../lib";
import { useAction } from "../ui/base";

export function PlaylistCsvImport() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" kind="btn ghost" onClick={() => setOpen(true)}>
        {t("playlists.csvImport")}
      </Button>
      {open && <ImportDialog close={() => setOpen(false)} />}
    </>
  );
}

function ImportDialog({ close }: { close: () => void }) {
  const nav = useNavigate();
  const act = useAction({ immediate: true });
  const [file, setFile] = useState<File>();
  const [title, setTitle] = useState("");
  const [preview, setPreview] = useState<PlaylistCsvPreview>();
  const matched = preview?.rows.filter((row) => row.trackId !== null) ?? [];
  const unmatched = preview?.rows.filter((row) => row.trackId === null) ?? [];

  const previewFile = () =>
    act.run(async () => {
      if (!file) return;
      setPreview(undefined);
      if (file.size > PLAYLIST_CSV_BYTES) throw new Error(t("playlists.csvTooLarge"));
      setPreview(await api<PlaylistCsvPreview>("/playlists/import/preview", { body: { csv: await file.text() } }));
    });

  const create = (e: FormEvent) => {
    e.preventDefault();
    if (!matched.length || !title.trim()) return;
    act.run(async () => {
      const trackIds = matched.map((row) => row.trackId);
      const playlist = await api<PlaylistCreated>("/playlists/import", { body: { title, trackIds } });
      nav(`/playlist/${playlist.id}`);
    });
  };

  return (
    <Modal title={t("playlists.csvImport")} onClose={() => !act.busy && close()} width={600}>
      <form className="form" onSubmit={create}>
        <p>{t("playlists.csvFormat")}</p>
        <Input
          type="file"
          accept=".csv,text/csv"
          aria-label={t("playlists.csvFile")}
          disabled={act.busy}
          onChange={(e) => {
            setFile(e.target.files?.[0]);
            setPreview(undefined);
          }}
        />
        <div className="row">
          <Button type="button" kind="btn ghost" disabled={!file || act.busy} onClick={previewFile}>
            {t("playlists.csvPreview")}
          </Button>
        </div>
        {preview && (
          <>
            <p role="status">
              {t("playlists.csvPreviewSummary", { matched: matched.length, unmatched: unmatched.length })}
            </p>
            <PreviewRows label={t("playlists.csvUnmatched")} rows={unmatched} open />
            <PreviewRows label={t("playlists.csvMatched")} rows={matched} />
          </>
        )}
        <Input
          value={title}
          placeholder={t("user.newPlaylistTitle")}
          aria-label={t("user.newPlaylistTitle")}
          maxLength={100}
          disabled={act.busy}
          onChange={(e) => setTitle(e.target.value)}
        />
        {act.note}
        <div className="row">
          <Button kind="btn" loading={act.busy} disabled={!matched.length || !title.trim()}>
            {t("user.createPlaylist")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function PreviewRows({ label, rows, open }: { label: string; rows: PlaylistCsvRow[]; open?: boolean }) {
  if (!rows.length) return null;
  return (
    <details open={open}>
      <summary>{label}</summary>
      <ul className="max-h-48 overflow-auto break-words">
        {rows.map(({ row, artist, title }) => (
          <li key={row}>
            {t("playlists.csvRow", {
              row,
              artist: artist || t("playlists.csvMissingValue"),
              track: title || t("playlists.csvMissingValue"),
            })}
          </li>
        ))}
      </ul>
    </details>
  );
}

import { MoveUpIcon, MoveDownIcon } from "../icons";
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { t, tx } from "../i18n";
import { Button, Input, Modal, Textarea, useConfirm } from "../kit";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, dur, TITLES, useApi, useAuth, userUrl, useTitle } from "../lib";
import { Art, Async, Empty, useAction } from "../ui/base";
import { TrackList, type TrackRow } from "../ui/lists";
import { ReportButton } from "../ui/shoutbox";
import { PlayButton } from "../player";
import { Hero } from "./music/shared";
import type { PlaylistCreated, PlaylistOk, PlaylistPage as PlaylistData, PlaylistTrack } from "../../shared/playlists";

type PlaylistRow = PlaylistTrack & { position: number };
const PlaylistTracks = memo(TrackList<PlaylistRow>);
const playlistRowId = (row: PlaylistRow) => `playlist-entry-${row.entryId}`;

export function PlaylistPage() {
  const id = useParams().id;
  return <PlaylistView key={id} id={id!} />;
}

function PlaylistView({ id }: { id: string }) {
  const q = useApi<PlaylistData>(`/playlist/${id}`);
  const nav = useNavigate();
  const { me } = useAuth();
  const [edit, setEdit] = useState<{ title: string; description: string } | null>(null);
  const [add, setAdd] = useState({ artist: "", track: "" });
  const act = useAction({ immediate: true });
  const copy = useAction({ immediate: true });
  const reorder = useAction({ immediate: true });
  const [moving, setMoving] = useState<PlaylistRow | null>(null);
  const more = useAction({ immediate: true });
  const [extra, setExtra] = useState<PlaylistTrack[]>([]);
  const c = useConfirm();
  useTitle(q.error?.status === 404 ? TITLES.notFound : q.data?.title);

  const askDelete = (p: PlaylistData) =>
    c.ask({
      title: t("music.deletePlaylistTitle"),
      body: t("music.deletePlaylistBody", { title: p.title }),
      action: t("music.deletePlaylist"),
      danger: true,
      run: () =>
        api<PlaylistOk>(`/playlist/${id}`, { method: "DELETE" }).then(() => nav(`${userUrl(p.owner)}/playlists`)),
    });

  const saveDetails = (e: FormEvent) => {
    e.preventDefault();
    act.run(async () => {
      await api<PlaylistOk>(`/playlist/${id}`, { method: "PATCH", body: edit });
      setEdit(null);
      q.reload();
    });
  };

  const addTrack = (e: FormEvent) => {
    e.preventDefault();
    if (reorder.busy || more.busy) return;
    act.run(async () => {
      await api<PlaylistOk>(`/playlist/${id}/tracks`, { body: add });
      setAdd({ artist: add.artist, track: "" });
      q.reload();
    });
  };

  const saveCopy = () =>
    copy.run(async () => {
      const saved = await api<PlaylistCreated>(`/playlist/${id}/copy`, { method: "POST" });
      nav(`/playlist/${saved.id}`);
    });

  const removeEntry = async (entryId: number) => {
    await api<PlaylistOk>(`/playlist/${id}/tracks/${entryId}`, { method: "DELETE" });
    setExtra([]);
    q.reload();
  };
  const moveEntry = async (entryId: number, to: number) => {
    await api<PlaylistOk>(`/playlist/${id}/tracks/${entryId}/move`, { body: { to } });
    const p = q.data!;
    const tracks = [...p.tracks, ...extra];
    const from = tracks.findIndex((x) => x.entryId === entryId);
    if (from < 0 || to > tracks.length) {
      setExtra([]);
      q.reload();
      return;
    }
    const [moved] = tracks.splice(from, 1);
    tracks.splice(to - 1, 0, moved!);
    q.setData({ ...p, tracks: tracks.slice(0, p.limit) });
    setExtra(tracks.slice(p.limit));
  };

  const loadMore = (p: PlaylistData) =>
    more.run(async () => {
      const page = Math.floor((p.tracks.length + extra.length) / p.limit) + 1;
      const next = await api<PlaylistData>(`/playlist/${id}?page=${page}&limit=${p.limit}`);
      setExtra((prev) => [...prev, ...next.tracks]);
    });

  const entries = q.data?.tracks;
  const tracks = useMemo(() => [...(entries ?? []), ...extra], [entries, extra]);
  const rows = useMemo(() => tracks.map((track, i) => ({ ...track, position: i + 1 })), [tracks]);
  const total = q.data?.total ?? 0;
  const handlers = useRef({ moveEntry, removeEntry, reorder });
  useLayoutEffect(() => {
    handlers.current = { moveEntry, removeEntry, reorder };
  });
  const reorderPending = reorder.busy;
  const actionsDisabled = reorderPending || more.busy || act.busy;
  const trackActions = useCallback(
    (r: TrackRow<PlaylistRow>) =>
      r._np ? null : (
        <span className="inline-flex items-center gap-2 whitespace-nowrap">
          <Button
            kind="link small"
            aria-label={t("music.moveUp", { track: r.title })}
            aria-busy={reorderPending}
            disabled={actionsDisabled || r.position === 1}
            onClick={() => handlers.current.reorder.run(() => handlers.current.moveEntry(r.entryId, r.position - 1))}
          >
            <MoveUpIcon />
          </Button>
          <Button
            kind="link small"
            aria-label={t("music.moveDown", { track: r.title })}
            aria-busy={reorderPending}
            disabled={actionsDisabled || r.position === tracks.length}
            onClick={() => handlers.current.reorder.run(() => handlers.current.moveEntry(r.entryId, r.position + 1))}
          >
            <MoveDownIcon />
          </Button>
          <Button
            kind="link small"
            aria-label={t("music.moveTrack", { track: r.title })}
            aria-haspopup="dialog"
            disabled={actionsDisabled || total < 2}
            onClick={() => setMoving(r)}
          >
            {t("music.move")}
          </Button>
          <RemoveTrackButton
            track={r.title}
            disabled={actionsDisabled}
            remove={() => handlers.current.removeEntry(r.entryId)}
          />
        </span>
      ),
    [tracks.length, total, reorderPending, actionsDisabled]
  );

  return (
    <Async q={q}>
      {(p) => {
        const length = dur(tracks.reduce((s, track) => s + track.duration, 0)) || "0:00";
        const sub = (
          <>
            {tx("music.playlistBy", {
              owner: (
                <Link to={userUrl(p.owner)}>
                  <Username name={p.owner} />
                </Link>
              ),
            })}{" "}
            · {t("music.trackCount", { count: p.total })} · {length}
          </>
        );
        const actions = (
          <>
            <PlayButton queue={tracks} label={t("music.playPlaylist")} />
            <Button kind="btn ghost" href={`/api/playlist/${p.id}/export`} download>
              {t("playlists.csvExport")}
            </Button>
            {me && p.canCopy && (
              <Button kind="btn ghost" loading={copy.busy} onClick={saveCopy}>
                {t("playlists.saveCopy")}
              </Button>
            )}
            {p.mine ? (
              <>
                <Button kind="btn ghost" onClick={() => setEdit({ title: p.title, description: p.description })}>
                  {t("music.editDetails")}
                </Button>
                <Button kind="btn ghost" onClick={() => askDelete(p)}>
                  {t("music.delete")}
                </Button>
              </>
            ) : (
              <ReportButton type="playlist" id={p.id} kind="btn ghost" />
            )}
          </>
        );
        return (
          <>
            {c.dialog}
            {moving && (
              <MoveTrackDialog
                track={moving}
                total={p.total}
                close={() => setMoving(null)}
                move={(to) => moveEntry(moving.entryId, to)}
              />
            )}
            <Hero
              art={<Art image={tracks[0]?.image} />}
              kicker={t("music.playlist")}
              title={p.title}
              sub={sub}
              actions={actions}
            >
              {p.description && <p className="prose">{p.description}</p>}
              {p.copiedFrom && (
                <p className="prose">
                  {tx("playlists.copiedFrom", {
                    playlist: <Link to={`/playlist/${p.copiedFrom.id}`}>{p.copiedFrom.title}</Link>,
                    owner: <Link to={userUrl(p.copiedFrom.owner)}>{p.copiedFrom.owner}</Link>,
                  })}
                </p>
              )}
            </Hero>
            <div className="wrap page">
              {copy.note}
              {edit && (
                <form className="form card" onSubmit={saveDetails}>
                  <label>
                    {t("music.title")}
                    <Input
                      value={edit.title}
                      onChange={(e) => setEdit({ ...edit, title: e.target.value })}
                      required
                      maxLength={100}
                    />
                  </label>
                  <label>
                    {t("music.description")}
                    <Textarea
                      rows={3}
                      value={edit.description}
                      onChange={(e) => setEdit({ ...edit, description: e.target.value })}
                      maxLength={500}
                    />
                  </label>
                  {act.note}
                  <div className="row">
                    <Button kind="btn" loading={act.busy}>
                      {t("music.save")}
                    </Button>
                    <Button type="button" kind="btn ghost" onClick={() => setEdit(null)}>
                      {t("music.cancel")}
                    </Button>
                  </div>
                </form>
              )}
              {reorder.note}
              {tracks.length ? (
                <PlaylistTracks
                  items={rows}
                  numbered
                  showDuration
                  rowId={playlistRowId}
                  actions={p.mine ? trackActions : undefined}
                />
              ) : (
                <Empty>{p.mine ? t("music.playlistEmptyMine") : t("music.playlistEmpty")}</Empty>
              )}
              {tracks.length < p.total && (
                <>
                  {more.note}
                  <div className="row">
                    <Button
                      kind="btn ghost"
                      loading={more.busy}
                      disabled={reorderPending || act.busy}
                      onClick={() => loadMore(p)}
                    >
                      {t("music.loadMoreTracks")}
                    </Button>
                  </div>
                </>
              )}
              {p.mine && (
                <form className="inline-form" onSubmit={addTrack}>
                  <Input
                    value={add.artist}
                    onChange={(e) => setAdd({ ...add, artist: e.target.value })}
                    placeholder={t("music.artist")}
                    aria-label={t("music.artist")}
                    required
                  />
                  <Input
                    value={add.track}
                    onChange={(e) => setAdd({ ...add, track: e.target.value })}
                    placeholder={t("music.track")}
                    aria-label={t("music.track")}
                    required
                  />
                  <Button kind="btn" loading={act.busy} disabled={reorderPending || more.busy}>
                    {t("music.addTrack")}
                  </Button>
                  {!edit && act.note}
                </form>
              )}
            </div>
          </>
        );
      }}
    </Async>
  );
}

function MoveTrackDialog({
  track,
  total,
  close,
  move,
}: {
  track: PlaylistRow;
  total: number;
  close: () => void;
  move: (to: number) => Promise<void>;
}) {
  const act = useAction({ immediate: true });
  const [position, setPosition] = useState(String(track.position));
  const destination = Number(position);
  const submit = (to: number) =>
    act.run(async () => {
      await move(to);
      close();
    });
  return (
    <Modal
      title={t("music.moveTrack", { track: track.title })}
      onClose={() => {
        if (!act.busy) close();
      }}
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (
            Number.isSafeInteger(destination) &&
            destination >= 1 &&
            destination <= total &&
            destination !== track.position
          ) {
            submit(destination);
          }
        }}
      >
        <label>
          {t("music.movePosition", { total })}
          <Input
            type="number"
            min={1}
            max={total}
            step={1}
            required
            autoFocus
            value={position}
            aria-label={t("music.movePosition", { total })}
            onChange={(e) => setPosition(e.target.value)}
          />
        </label>
        {act.note}
        <div className="row">
          <Button kind="btn" loading={act.busy}>
            {t("music.move")}
          </Button>
          <Button type="button" kind="btn ghost" disabled={act.busy || track.position === 1} onClick={() => submit(1)}>
            {t("music.moveToTop")}
          </Button>
          <Button
            type="button"
            kind="btn ghost"
            disabled={act.busy || track.position === total}
            onClick={() => submit(total)}
          >
            {t("music.moveToBottom")}
          </Button>
          <Button type="button" kind="btn ghost" disabled={act.busy} onClick={close}>
            {t("music.cancel")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function RemoveTrackButton({
  track,
  disabled,
  remove,
}: {
  track: string;
  disabled: boolean;
  remove: () => Promise<void>;
}) {
  const act = useAction();
  return (
    <div className="flex flex-col items-start whitespace-normal">
      <Button
        kind="link small"
        aria-label={t("music.removeTrack", { track })}
        loading={act.busy}
        disabled={disabled}
        onClick={() => act.run(remove)}
      >
        {t("music.remove")}
      </Button>
      {act.note}
    </div>
  );
}
import { Username } from "../ui/username";

import { MoveUpIcon, MoveDownIcon } from "../icons";
import { useState, type FormEvent } from "react";
import { t, tx } from "../i18n";
import { Button, Input, Textarea, useConfirm } from "../kit";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, dur, TITLES, useApi, userUrl, useTitle } from "../lib";
import { Art, Async, Empty, useAction } from "../ui/base";
import { TrackList } from "../ui/lists";
import { ReportButton } from "../ui/shoutbox";
import { PlayButton } from "../player";
import { Hero } from "./music/shared";
import type { PlaylistOk, PlaylistPage as PlaylistData, PlaylistTrack } from "../../shared/playlists";

export function PlaylistPage() {
  const id = useParams().id;
  return <PlaylistView key={id} id={id!} />;
}

function PlaylistView({ id }: { id: string }) {
  const q = useApi<PlaylistData>(`/playlist/${id}`);
  const nav = useNavigate();
  const [edit, setEdit] = useState<{ title: string; description: string } | null>(null);
  const [add, setAdd] = useState({ artist: "", track: "" });
  const act = useAction();
  const reorder = useAction();
  const [reorderPending, setReorderPending] = useState(false);
  const more = useAction();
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
    act.run(async () => {
      await api<PlaylistOk>(`/playlist/${id}/tracks`, { body: add });
      setAdd({ artist: add.artist, track: "" });
      q.reload();
    });
  };

  const removeEntry = async (entryId: number) => {
    await api<PlaylistOk>(`/playlist/${id}/tracks/${entryId}`, { method: "DELETE" });
    setExtra([]);
    q.reload();
  };
  // one move at a time, applied locally first so the next click starts from the new order
  const moveEntry = (entryId: number, to: number) =>
    reorder.run(async () => {
      setReorderPending(true);
      try {
        await api<PlaylistOk>(`/playlist/${id}/tracks/${entryId}/move`, { body: { to } });
        const p = q.data!;
        const tracks = [...p.tracks, ...extra];
        const [moved] = tracks.splice(
          tracks.findIndex((x) => x.entryId === entryId),
          1
        );
        tracks.splice(to - 1, 0, moved!);
        setExtra([]);
        q.setData({ ...p, tracks });
        q.reload();
      } finally {
        setReorderPending(false);
      }
    });

  const loadMore = (p: PlaylistData) =>
    more.run(async () => {
      const page = Math.floor((p.tracks.length + extra.length) / p.limit) + 1;
      const next = await api<PlaylistData>(`/playlist/${id}?page=${page}&limit=${p.limit}`);
      setExtra((prev) => [...prev, ...next.tracks]);
    });

  return (
    <Async q={q}>
      {(p) => {
        const tracks = [...p.tracks, ...extra];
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
            <Hero
              art={<Art image={tracks[0]?.image} />}
              kicker={t("music.playlist")}
              title={p.title}
              sub={sub}
              actions={actions}
            >
              {p.description && <p className="prose">{p.description}</p>}
            </Hero>
            <div className="wrap page">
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
                <TrackList
                  items={tracks.map((track, i) => ({ ...track, position: i + 1 }))}
                  numbered
                  showDuration
                  actions={
                    p.mine
                      ? (r) =>
                          r._np ? null : (
                            <div className="inline-flex items-center gap-2 whitespace-nowrap">
                              <Button
                                kind="link small"
                                aria-label={t("music.moveUp", { track: r.title })}
                                aria-busy={reorderPending}
                                disabled={reorderPending || r.position === 1}
                                onClick={() => moveEntry(r.entryId, r.position - 1)}
                              >
                                <MoveUpIcon />
                              </Button>
                              <Button
                                kind="link small"
                                aria-label={t("music.moveDown", { track: r.title })}
                                aria-busy={reorderPending}
                                disabled={reorderPending || r.position === tracks.length}
                                onClick={() => moveEntry(r.entryId, r.position + 1)}
                              >
                                <MoveDownIcon />
                              </Button>
                              <RemoveTrackButton
                                key={r.entryId}
                                track={r.title}
                                remove={() => removeEntry(r.entryId)}
                              />
                            </div>
                          )
                      : undefined
                  }
                />
              ) : (
                <Empty>{p.mine ? t("music.playlistEmptyMine") : t("music.playlistEmpty")}</Empty>
              )}
              {tracks.length < p.total && (
                <>
                  {more.note}
                  <div className="row">
                    <Button kind="btn ghost" loading={more.busy} onClick={() => loadMore(p)}>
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
                  <Button kind="btn" loading={act.busy}>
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

function RemoveTrackButton({ track, remove }: { track: string; remove: () => Promise<void> }) {
  const act = useAction();
  return (
    <div className="flex flex-col items-start whitespace-normal">
      <Button
        kind="link small"
        aria-label={t("music.removeTrack", { track })}
        loading={act.busy}
        onClick={() => act.run(remove)}
      >
        {t("music.remove")}
      </Button>
      {act.note}
    </div>
  );
}
import { Username } from "../ui/username";

import { DotsSixVertical } from "@phosphor-icons/react";
import { Suspense, useState, type FormEvent, type KeyboardEvent } from "react";
import { Button, Input, Modal, SearchField, Select } from "../../kit";
import { api, num, qs, useApi } from "../../lib";
import { Async } from "../../ui/base";
import { COMPACT_LIST, WIDE_SEARCH, useAction2, type AdminKey } from "../common";
import { t, tx } from "../i18n";
import type {
  CatalogueDetails,
  CatalogueItem,
  CatalogueMerged,
  CatalogueSearch,
  Ok,
  Tracklist,
  TracklistTrack,
} from "../../../shared/admin-content";
import { Ico } from "../../icons";

type KindKeys = Record<string, AdminKey>;
const RENAME_KIND: KindKeys = { artist: "admin.renameArtist", album: "admin.renameAlbum", track: "admin.renameTrack" };
const MERGE_KIND: KindKeys = { artist: "admin.mergeArtist", album: "admin.mergeAlbum", track: "admin.mergeTrack" };
const MERGE_FROM: KindKeys = {
  artist: "admin.mergeFromArtist",
  album: "admin.mergeFromAlbum",
  track: "admin.mergeFromTrack",
};
const FIND_KEEP: KindKeys = {
  artist: "admin.findArtistKeep",
  album: "admin.findAlbumKeep",
  track: "admin.findTrackKeep",
};
const EDIT_DETAILS: KindKeys = {
  artist: "admin.editArtistDetails",
  album: "admin.editAlbumDetails",
  track: "admin.editTrackDetails",
};
const NO_OTHER: KindKeys = { artist: "admin.noOtherArtist", album: "admin.noOtherAlbum", track: "admin.noOtherTrack" };

const nameBy = (name: string, artist: string | null) => (artist ? t("admin.nameByArtist", { name, artist }) : name);
function boldBy(it: { name: string; artist: string | null }) {
  if (!it.artist) return <b>{it.name}</b>;
  return tx("admin.nameByArtist", { name: <b>{it.name}</b>, artist: it.artist });
}

export type EditTarget = Pick<CatalogueItem, "id" | "name" | "artist">;
type DialogProps = { kind: string; item: EditTarget; close: () => void; done: (msg: string) => void };
type RenameProps = Omit<DialogProps, "done"> & { done: (msg: string, name: string) => void };

export function RenameDialog({ kind, item, close, done }: RenameProps) {
  const [name, setName] = useState(item.name);
  const act = useAction2();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    act.run(async () => {
      await api<Ok>("/admin/catalogue/rename", { body: { kind, id: item.id, name } });
      done(t("admin.renamed", { from: item.name, to: name.trim() }), name.trim());
    });
  };
  return (
    <Modal title={t(RENAME_KIND[kind])} onClose={close}>
      <form className="form" onSubmit={submit}>
        <p className="muted small">{t("admin.renameIntro", { item: nameBy(item.name, item.artist) })}</p>
        <label>
          {t("admin.newName")}
          <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus aria-label={t("admin.newName")} />
        </label>
        {act.note}
        <div className="row">
          <Button kind="btn" loading={act.busy} disabled={!name.trim() || name.trim() === item.name}>
            {t("admin.rename")}
          </Button>
          <Button kind="btn ghost" type="button" onClick={close}>
            {t("admin.cancel")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function MergeDialog({ kind, item, close, done }: DialogProps & { item: CatalogueItem }) {
  const [text, setText] = useState(item.name);
  const [term, setTerm] = useState(item.name);
  const [pick, setPick] = useState<CatalogueItem | null>(null);
  const act = useAction2();
  const search = (e: FormEvent) => {
    e.preventDefault();
    setTerm(text.trim());
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!pick) return;
    act.run(async () => {
      const r = await api<CatalogueMerged>("/admin/catalogue/merge", {
        body: { kind, source: item.id, target: pick.id },
      });
      if (r.merged === undefined) done(t("admin.mergedInto", { from: item.name, to: pick.name }));
      else done(t("admin.mergedIntoCounts", { from: item.name, to: pick.name, merged: r.merged, moved: r.moved ?? 0 }));
    });
  };
  return (
    <Modal title={t(MERGE_KIND[kind])} onClose={close}>
      <div className="form">
        <p className="small">{tx(MERGE_FROM[kind], { item: boldBy(item), id: item.id })}</p>
        {!pick ? (
          <>
            <form className={WIDE_SEARCH} onSubmit={search}>
              <SearchField value={text} onChange={setText} placeholder={t(FIND_KEEP[kind])} autoFocus />
            </form>
            <Suspense fallback={<p className="muted small">{t("admin.searching")}</p>}>
              <MergeResults
                kind={kind}
                term={term}
                fallback={item.artist}
                skip={[item.id]}
                pickLabel={t("admin.keepThis")}
                onPick={setPick}
              />
            </Suspense>
          </>
        ) : (
          <form className="form" onSubmit={submit}>
            <p className="notice">
              {tx("admin.mergeConfirm", {
                source: <b>{item.name}</b>,
                sourceId: item.id,
                sourceScrobbles: num(item.scrobbles),
                target: boldBy(pick),
                targetId: pick.id,
                targetScrobbles: num(pick.scrobbles),
              })}
            </p>
            {act.note}
            <div className="row">
              <Button kind="btn danger" loading={act.busy}>
                {t("admin.merge")}
              </Button>
              <Button kind="btn ghost" type="button" onClick={() => setPick(null)}>
                {t("admin.pickAnother")}
              </Button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}

export function DetailsDialog(props: DialogProps) {
  return (
    <Modal title={t(EDIT_DETAILS[props.kind])} onClose={props.close}>
      <Suspense fallback={<p className="muted small">{t("admin.loading")}</p>}>
        <DetailsLoader {...props} />
      </Suspense>
    </Modal>
  );
}

function DetailsLoader(props: DialogProps) {
  const q = useApi<CatalogueDetails>(`/admin/catalogue/details${qs({ kind: props.kind, id: props.item.id })}`);
  return <Async q={q}>{(d) => <DetailsForm {...props} initial={d} />}</Async>;
}

const releaseTypes = (): [string, string][] => [
  ["", t("admin.releaseTypeUnset")],
  ["album", t("admin.releaseTypeAlbum")],
  ["single", t("admin.releaseTypeSingle")],
  ["ep", t("admin.releaseTypeEp")],
  ["broadcast", t("admin.releaseTypeBroadcast")],
  ["other", t("admin.releaseTypeOther")],
];

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

function seconds(text: string): number {
  const [m, s] = text.split(":");
  return s === undefined ? Number(m) : Number(m) * 60 + Number(s);
}

function DetailsForm({ kind, item, initial, close, done }: DialogProps & { initial: CatalogueDetails }) {
  const [mbid, setMbid] = useState(initial.mbid ?? "");
  const [spotifyId, setSpotifyId] = useState(initial.spotifyId ?? "");
  const [releaseDate, setReleaseDate] = useState(initial.releaseDate ?? "");
  const [releaseType, setReleaseType] = useState(initial.releaseType ?? "");
  const [length, setLength] = useState(initial.duration ? clock(initial.duration) : "");
  const act = useAction2();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const fields: Record<string, CatalogueDetails> = {
      artist: { mbid, spotifyId },
      album: { releaseDate, releaseType, mbid },
      track: { duration: seconds(length || "0") },
    };
    const changed = Object.entries(fields[kind]!).filter(
      ([k, v]) => v !== (initial[k as keyof CatalogueDetails] ?? "")
    );
    act.run(async () => {
      await api<Ok>("/admin/catalogue/details", { body: { kind, id: item.id, ...Object.fromEntries(changed) } });
      done(t("admin.savedDetails", { name: item.name }));
    });
  };
  return (
    <form className="form" onSubmit={submit}>
      <p className="muted small">{t("admin.detailsIntro", { item: nameBy(item.name, item.artist) })}</p>
      {kind === "album" && (
        <>
          <label>
            {t("admin.releaseDate")} <span className="muted small">{t("admin.releaseDateHint")}</span>
            <Input value={releaseDate} onChange={(e) => setReleaseDate(e.target.value)} autoFocus />
          </label>
          <Select
            label={t("admin.releaseType")}
            value={releaseType}
            onChange={setReleaseType}
            options={releaseTypes()}
          />
        </>
      )}
      {kind === "track" && (
        <label>
          {t("admin.length")} <span className="muted small">{t("admin.lengthHint")}</span>
          <Input value={length} onChange={(e) => setLength(e.target.value)} autoFocus />
        </label>
      )}
      {kind !== "track" && (
        <label>
          {t("admin.fieldMbid")}
          <Input value={mbid} onChange={(e) => setMbid(e.target.value)} />
        </label>
      )}
      {kind === "artist" && (
        <label>
          {t("admin.fieldSpotifyId")}
          <Input value={spotifyId} onChange={(e) => setSpotifyId(e.target.value)} />
        </label>
      )}
      {act.note}
      <div className="row">
        <Button kind="btn" loading={act.busy}>
          {t("admin.save")}
        </Button>
        <Button kind="btn ghost" type="button" onClick={close}>
          {t("admin.cancel")}
        </Button>
      </div>
    </form>
  );
}

type TracklistProps = { item: EditTarget; close: () => void; done: (msg: string) => void };

export function TracklistDialog({ item, close, done }: TracklistProps) {
  return (
    <Modal title={t("admin.editTrackList")} onClose={close}>
      <Suspense fallback={<p className="muted small">{t("admin.loading")}</p>}>
        <TracklistEditor item={item} close={close} done={done} />
      </Suspense>
    </Modal>
  );
}

const TRACK_ROW = "flex items-center gap-2 min-h-11 pe-1 border-b border-site-line bg-site-bg";
const GRIP =
  "grid place-items-center px-0.5 py-1.5 bg-transparent border-0 text-site-muted cursor-grab active:cursor-grabbing touch-none";

function TracklistEditor({ item, close, done }: TracklistProps) {
  const q = useApi<Tracklist>(`/admin/catalogue/tracklist${qs({ id: item.id })}`);
  return <Async q={q}>{(d) => <TracklistForm item={item} initial={d.tracks} close={close} done={done} />}</Async>;
}

function moved<T>(list: T[], from: number, to: number) {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

function TracklistForm({ item, initial, close, done }: TracklistProps & { initial: TracklistTrack[] }) {
  const [list, setList] = useState(initial);
  const [grabbed, setGrabbed] = useState<number | null>(null);
  const [text, setText] = useState(item.artist ?? "");
  const [term, setTerm] = useState(item.artist ?? "");
  const act = useAction2();
  const ids = list.map((track) => track.id);
  const changed = ids.join() !== initial.map((track) => track.id).join();
  const nudge = (index: number) => (e: KeyboardEvent) => {
    const to = e.key === "ArrowUp" ? index - 1 : e.key === "ArrowDown" ? index + 1 : -1;
    if (to < 0 || to >= list.length) return;
    e.preventDefault();
    setList(moved(list, index, to));
    requestAnimationFrame(() => document.getElementById(`track-grip-${to}`)?.focus());
  };
  const add = (it: CatalogueItem) => setList([...list, { id: it.id, name: it.name, artist: it.artist ?? "" }]);
  // new tracks get a temporary negative id until saving creates them
  const addNew = () => {
    setList([...list, { id: -Date.now(), name: term, artist: item.artist ?? "" }]);
    setText("");
    setTerm(item.artist ?? "");
  };
  const listed = list.some((track) => track.name.toLowerCase() === term.toLowerCase());
  const offerNew = term !== "" && term !== item.artist && !listed;
  const search = (e: FormEvent) => {
    e.preventDefault();
    setTerm(text.trim());
  };
  const save = () =>
    act.run(async () => {
      const tracks = list.map((track) => (track.id > 0 ? track.id : track.name));
      await api<Ok>("/admin/catalogue/tracklist", { body: { id: item.id, tracks } });
      done(t("admin.savedTrackList", { name: item.name, count: list.length }));
    });
  return (
    <div className="form">
      <p className="muted small">
        {t("admin.trackListIntro", { item: t("admin.nameByArtist", { name: item.name, artist: item.artist ?? "" }) })}
      </p>
      {list.length === 0 ? (
        <p className="muted small">{t("admin.noTracks")}</p>
      ) : (
        <ol className="list-none w-full m-0 p-0 max-h-[40vh] overflow-auto border-t border-site-line">
          {list.map((track, i) => (
            <li
              key={track.id}
              draggable={grabbed !== null}
              onDragStart={(e) => e.dataTransfer.setData("text/plain", String(i))}
              onDragOver={(e) => {
                if (grabbed === null) return;
                e.preventDefault();
                if (grabbed === i) return;
                setList(moved(list, grabbed, i));
                setGrabbed(i);
              }}
              onDragEnd={() => setGrabbed(null)}
              className={`${TRACK_ROW}${grabbed === i ? " opacity-50" : ""}`}
            >
              <button
                id={`track-grip-${i}`}
                type="button"
                className={GRIP}
                aria-label={t("admin.reorderTrack", { name: track.name })}
                onPointerDown={() => setGrabbed(i)}
                onPointerUp={() => setGrabbed(null)}
                onKeyDown={nudge(i)}
              >
                <DotsSixVertical aria-hidden weight="bold" size={18} />
              </button>
              <span className="muted small w-6 text-end tabular-nums">{i + 1}</span>
              <span className="grow min-w-0 truncate">
                {track.name}
                {track.artist !== item.artist && (
                  <span className="muted"> {t("admin.byName", { name: track.artist })}</span>
                )}
                {track.id < 0 && <span className="muted small"> {t("admin.new")}</span>}
              </span>
              <Button
                kind="btn ghost small"
                type="button"
                aria-label={t("admin.removeTrack", { name: track.name })}
                onClick={() => setList(list.filter((x) => x.id !== track.id))}
              >
                <Ico.X />
              </Button>
            </li>
          ))}
        </ol>
      )}
      <form className={WIDE_SEARCH} onSubmit={search}>
        <SearchField value={text} onChange={setText} placeholder={t("admin.findTrackToAdd")} />
      </form>
      {offerNew && (
        <Button kind="btn ghost small" type="button" onClick={addNew}>
          {t("admin.addAsNewTrack", { name: term })}
        </Button>
      )}
      <Suspense fallback={<p className="muted small">{t("admin.searching")}</p>}>
        <MergeResults
          kind="track"
          term={term}
          fallback={item.artist}
          skip={ids}
          pickLabel={t("admin.add")}
          onPick={add}
        />
      </Suspense>
      {act.note}
      <div className="row">
        <Button kind="btn" type="button" loading={act.busy} disabled={!changed} onClick={save}>
          {t("admin.save")}
        </Button>
        <Button kind="btn ghost" type="button" onClick={close}>
          {t("admin.cancel")}
        </Button>
      </div>
    </div>
  );
}

type MergeResultsProps = {
  kind: string;
  term: string;
  fallback: string | null;
  skip: number[];
  pickLabel: string;
  onPick: (it: CatalogueItem) => void;
};

// with no other match by name, the artist's others are the likely targets (a single into its album)
function MergeResults({ kind, term, fallback, skip, pickLabel, onPick }: MergeResultsProps) {
  const q = useApi<CatalogueSearch>(`/admin/catalogue/search${qs({ kind, q: term, limit: 8 })}`);
  return (
    <Async q={q}>
      {(d) => {
        const items = d.items.filter((x) => !skip.includes(x.id));
        if (items.length === 0 && fallback && fallback !== term) {
          return (
            <MergeResults
              kind={kind}
              term={fallback}
              fallback={null}
              skip={skip}
              pickLabel={pickLabel}
              onPick={onPick}
            />
          );
        }
        if (items.length === 0) return <p className="muted small">{t(NO_OTHER[kind])}</p>;
        return (
          <ul className={`${COMPACT_LIST} max-h-[320px] overflow-auto [&>li]:items-center`}>
            {items.map((x) => (
              <li key={x.id}>
                <span>
                  <b>{x.name}</b>
                  {x.artist && <span className="muted"> {t("admin.byName", { name: x.artist })}</span>}{" "}
                  <span className="muted small">
                    #{x.id} · {t("admin.scrobbleCount", { count: x.scrobbles })}
                  </span>
                </span>
                <Button kind="btn ghost small" type="button" onClick={() => onPick(x)}>
                  {pickLabel}
                </Button>
              </li>
            ))}
          </ul>
        );
      }}
    </Async>
  );
}

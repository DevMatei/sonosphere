import { Username } from "../../ui/username";
import { type FormEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Input } from "../../kit";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { api, artistUrl, date, invalidateAll, enc, num, qs, useApi, userUrl } from "../../lib";
import { t, tx } from "../../i18n";
import { Art, Async, DateRange, Empty, Section, Stat, useAction, useRange } from "../../ui/base";
import { BarChart, weekTrend } from "../../ui/charts";
import { Grid, RankList, TrackList, type TrackRow } from "../../ui/lists";
import { ScrobbleMenu } from "../../ui/scrobble-menu";
import { useReportScrobbleReceipt } from "../../ui/scrobble-receipt";
import type { RecentTrack, ScrobblesDeleted, TopAlbum, TopArtist, TopTrack } from "../../../shared/listening";
import type { UserArtistLibrary, UserRecent, UserTop } from "../../../shared/users";
import { scrobbleAnchor } from "../../../shared/paths";

// The deferred API response can still contain rows from the previous tab.
function classifyRows(data: UserRecent | UserTop | null, kind: string) {
  const items: (RecentTrack | TopArtist | TopAlbum | TopTrack)[] = data?.items ?? [];
  if (kind === "scrobbles") {
    const recent: RecentTrack[] = [];
    const ids: number[] = [];
    for (const row of items) {
      if (!("playedAt" in row)) continue;
      recent.push(row);
      ids.push(row.id);
    }
    return { kind: "scrobbles" as const, items: recent, ids };
  }
  if (kind === "artists") {
    return { kind: "artists" as const, items: items.filter((row): row is TopArtist => !("title" in row)) };
  }
  if (kind === "albums") {
    return {
      kind: "albums" as const,
      items: items.filter((row): row is TopAlbum => "title" in row && !("duration" in row)),
    };
  }
  return {
    kind: "tracks" as const,
    items: items.filter((row): row is TopTrack => "duration" in row && "listeners" in row),
  };
}

const scrobbleRowId = (row: RecentTrack) => scrobbleAnchor(row.id);

const ScrobbleCheckbox = memo(function ScrobbleCheckbox({
  row,
  checked,
  onPick,
}: {
  row: RecentTrack;
  checked: boolean;
  onPick: (id: number, on: boolean, shift: boolean) => void;
}) {
  return (
    <Input
      type="checkbox"
      aria-label={t("user.selectTrack", { title: row.title })}
      checked={checked}
      onChange={(e) => {
        // React derives checkbox changes from clicks, so shiftKey lives on the native event.
        const shift = e.nativeEvent instanceof MouseEvent && e.nativeEvent.shiftKey;
        onPick(row.id, e.target.checked, shift);
      }}
    />
  );
});

export function rangeIds(ids: number[], anchor: number | null, target: number): number[] {
  if (anchor === null) return [];
  let a = -1;
  let b = -1;
  for (let i = 0; i < ids.length && (a < 0 || b < 0); i++) {
    if (ids[i] === anchor) a = i;
    if (ids[i] === target) b = i;
  }
  if (a < 0 || b < 0) return [];
  return ids.slice(Math.min(a, b), Math.max(a, b) + 1);
}

const libraryTabs = () => [
  ["", t("user.statScrobbles")],
  ["/artists", t("user.statArtists")],
  ["/albums", t("user.statAlbums")],
  ["/tracks", t("user.statTracks")],
];

function kindCount(kind: string, count: number) {
  if (kind === "artists") return t("user.artistCount", { count });
  if (kind === "albums") return t("user.albumCount", { count });
  return t("user.trackCount", { count });
}

function summary(d: UserRecent | UserTop, kind: string) {
  if ("hidden" in d || d.total === undefined) return "";
  if (kind === "scrobbles") return t("user.scrobbleCount", { count: d.total });
  const total = kindCount(kind, d.total);
  if (!("counts" in d && d.counts)) return total;
  return `${total} · ${t("user.scrobbleCount", { count: d.counts.playcount })}`;
}

const filterFields = [
  ["artist", "music.artist"],
  ["album", "player.album"],
  ["albumArtist", "user.libraryAlbumArtist"],
  ["source", "user.librarySource"],
] as const;
const reportFilters = ["artistId", "albumId", "trackId"] as const;

function LibraryFilters() {
  const [sp] = useSearchParams();
  const values = filterFields.map(([key]) => sp.get(key) ?? "");
  return <LibraryFilterForm key={JSON.stringify(values)} values={values} />;
}

function LibraryFilterForm({ values }: { values: string[] }) {
  const [sp, setSp] = useSearchParams();
  const [draft, setDraft] = useState(values);
  const active = values.some(Boolean) || reportFilters.some((key) => sp.has(key));
  const sourceList = "library-sources";

  const apply = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = new URLSearchParams(sp);
    for (const [i, [key]] of filterFields.entries()) {
      const value = draft[i]?.trim();
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!next.has("album")) next.delete("albumArtist");
    next.delete("page");
    next.delete("before");
    setSp(next);
  };

  const clear = () => {
    const next = new URLSearchParams(sp);
    for (const [key] of filterFields) next.delete(key);
    for (const key of reportFilters) next.delete(key);
    next.delete("page");
    next.delete("before");
    setSp(next);
  };

  return (
    <form className="library-filters" onSubmit={apply}>
      {filterFields.map(([key, label], i) => (
        <div className="library-filter-field" key={key}>
          <span>{t(label)}</span>
          <Input
            name={key}
            aria-label={t(label)}
            value={draft[i]}
            onChange={(e) => {
              const value = e.target.value;
              setDraft((current) => current.map((previous, index) => (index === i ? value : previous)));
            }}
            maxLength={255}
            list={key === "source" ? sourceList : undefined}
          />
        </div>
      ))}
      <datalist id={sourceList}>
        {["web", "spotify", "discord", "import", "relay", "lb:ListenBrainz"].map((source) => (
          <option value={source} key={source} />
        ))}
      </datalist>
      <Button kind="btn ghost small" type="submit">
        {t("user.applyLibraryFilters")}
      </Button>
      {active && (
        <Button kind="link small" type="button" onClick={clear}>
          {t("user.clear")}
        </Button>
      )}
    </form>
  );
}

export function Library({ name, mine }: { name: string; mine: boolean }) {
  const kind = useParams().kind || "scrobbles";
  const { hash, state } = useLocation();
  const selectedScrobble = state?.selectedScrobble;
  const linkedScrobble = kind === "scrobbles" ? /^#scrobble-(\d+)$/.exec(hash)?.[1] : undefined;
  const base = `${userUrl(name)}/library`;
  const [sp, setSp] = useSearchParams();
  const before = kind === "scrobbles" ? sp.get("before") : null;
  const page = Math.max(1, Math.floor(Number(sp.get("page"))) || 1);
  const range = useRange();
  const artist = sp.get("artist");
  const album = sp.get("album");
  const albumArtist = sp.get("albumArtist");
  const source = sp.get("source");
  const artistId = sp.get("artistId");
  const albumId = sp.get("albumId");
  const trackId = sp.get("trackId");
  const params = { name, page, limit: 50, ...range, artist, album, albumArtist, source, artistId, albumId, trackId };
  const q = useApi<UserRecent | UserTop>(
    kind === "scrobbles"
      ? `/user/recent${qs({ ...params, scrobble: linkedScrobble, before })}`
      : `/user/top${qs({ ...params, kind })}`
  );
  const [picked, setPicked] = useState<Set<number> | null>(null);
  const anchor = useRef<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const bulk = useAction();
  const reportReceipt = useReportScrobbleReceipt();

  const rows = useMemo(() => classifyRows(q.data, kind), [q.data, kind]);
  const recentIds = rows.kind === "scrobbles" ? rows.ids : undefined;
  const pageIds = useMemo(() => new Set(recentIds), [recentIds]);
  const stopPicking = useCallback(() => {
    anchor.current = null;
    setPicked(null);
    setConfirm(false);
  }, []);

  useEffect(() => {
    stopPicking();
    if (
      mine &&
      kind === "scrobbles" &&
      !before &&
      page === 1 &&
      typeof selectedScrobble === "number" &&
      Number.isSafeInteger(selectedScrobble) &&
      selectedScrobble > 0
    ) {
      setPicked(new Set([selectedScrobble]));
      anchor.current = selectedScrobble;
      // The seed rides in the history entry, so a refresh would reopen select mode. Consume it once;
      // keep the router's key/idx and leave its in-memory location alone so this visit keeps the seed.
      window.history.replaceState({ ...window.history.state, usr: null }, "");
    }
  }, [
    name,
    mine,
    kind,
    page,
    before,
    range.period,
    range.from,
    range.to,
    artist,
    album,
    albumArtist,
    source,
    artistId,
    albumId,
    trackId,
    selectedScrobble,
    linkedScrobble,
    stopPicking,
  ]);

  const hasLinkedScrobble = useMemo(
    () => linkedScrobble && recentIds?.some((id) => String(id) === linkedScrobble),
    [linkedScrobble, recentIds]
  );
  useEffect(() => {
    if (hasLinkedScrobble) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash, hasLinkedScrobble]);

  const pick = useCallback(
    (id: number, on: boolean, shift = false) => {
      const range = shift && recentIds ? rangeIds(recentIds, anchor.current, id) : [];
      // The anchor moves even when shift-clicking to deselect a range.
      anchor.current = id;
      setConfirm(false);
      setPicked((prev) => {
        const next = new Set(prev);
        for (const selected of range.length ? range : [id]) {
          if (on) next.add(selected);
          else next.delete(selected);
        }
        return next;
      });
    },
    [recentIds]
  );

  const removePicked = () =>
    bulk.run(async () => {
      const result = await api<ScrobblesDeleted>("/scrobbles/delete", { body: { ids: [...picked!] } });
      reportReceipt(result);
      stopPicking();
      invalidateAll();
    });

  const filters = new URLSearchParams(sp);
  filters.delete("page");
  filters.delete("before");
  const search = filters.size ? `?${filters}` : "";
  const go = (nextPage?: number, cursor?: string) => {
    const next = new URLSearchParams(filters);
    if (nextPage && nextPage > 1) next.set("page", String(nextPage));
    if (cursor) next.set("before", cursor);
    setSp(next);
    window.scrollTo({ top: 0 });
  };
  const rank = (page - 1) * 50 + 1;

  const bulkBar = (ids: number[]) => {
    if (!picked) {
      return (
        <Button kind="btn ghost small" type="button" onClick={() => setPicked(new Set())}>
          {t("user.selectScrobbles")}
        </Button>
      );
    }
    const all = picked.size === ids.length;
    const toggleAll = () => {
      anchor.current = null;
      setConfirm(false);
      setPicked(all ? new Set() : pageIds);
    };
    return (
      <>
        <b>{t("user.selectedCount", { count: picked.size })}</b>
        <Button kind="link small" type="button" onClick={toggleAll}>
          {all ? t("user.selectNone") : t("user.selectAllOnPage")}
        </Button>
        {confirm ? (
          <Button kind="btn danger small" type="button" loading={bulk.busy} onClick={removePicked}>
            {t("user.confirmDeleteScrobbles", { count: picked.size })}
          </Button>
        ) : (
          <Button kind="btn ghost small" type="button" disabled={!picked.size} onClick={() => setConfirm(true)}>
            {t("user.deleteSelected")}
          </Button>
        )}
        <Button kind="link small" type="button" onClick={stopPicking}>
          {t("user.cancel")}
        </Button>
        {bulk.note}
      </>
    );
  };

  const rowActions = useCallback(
    (row: TrackRow<RecentTrack>) => {
      if (row._np || !picked) return null;
      return <ScrobbleCheckbox row={row} checked={picked.has(row.id)} onPick={pick} />;
    },
    [picked, pick]
  );

  const onSelect = useCallback(
    (row: RecentTrack, e: { shiftKey: boolean }) => pick(row.id, !picked?.has(row.id), e.shiftKey),
    [picked, pick]
  );

  const data = q.data;
  const shareable = data && "shareable" in data && data.shareable;
  const timeActions = useCallback(
    (row: RecentTrack) => (
      <ScrobbleMenu row={row} shareable={!!shareable} onSelect={mine ? () => pick(row.id, true) : undefined} />
    ),
    [mine, pick, shareable]
  );
  const selecting = mine && !q.loading && picked !== null;
  const actions = selecting ? rowActions : undefined;
  const selectRow = selecting ? onSelect : undefined;
  const menu = (mine || shareable) && !q.loading && !selecting ? timeActions : undefined;
  const list = useMemo(() => {
    if (!data) return null;
    if ("hidden" in data) return <Empty>{tx("user.historyPrivate", { name: <Username name={name} /> })}</Empty>;
    if (rows.kind === "scrobbles") {
      return (
        <TrackList
          items={rows.items}
          nowPlaying={"nowPlaying" in data ? data.nowPlaying : null}
          time
          rowId={scrobbleRowId}
          actions={actions}
          onSelect={selectRow}
          timeActions={menu}
        />
      );
    }
    if (rows.kind === "artists") return <LibraryArtists items={rows.items} name={name} rank={rank} />;
    if (rows.kind === "albums") return <RankList kind="album" items={rows.items} rank={rank} />;
    return <TrackList items={rows.items} rank={rank} count="playcount" />;
  }, [data, rows, name, rank, actions, selectRow, menu]);

  return (
    <>
      <div className="toolbar">
        <nav className="tabs sub">
          {libraryTabs().map(([p, l]) => {
            const current = (p.slice(1) || "scrobbles") === kind;
            return (
              <Link
                key={p}
                className={current ? "active" : ""}
                aria-current={current ? "page" : undefined}
                to={base + p + search}
              >
                {l}
              </Link>
            );
          })}
        </nav>
        {!linkedScrobble && <DateRange />}
      </div>
      {!linkedScrobble && !(q.data && "hidden" in q.data) && <LibraryFilters />}
      <Async q={q}>
        {(d) => {
          const label = summary(d, kind);
          const nextBefore = "before" in d ? d.before : undefined;
          const more = kind === "scrobbles" ? !!nextBefore : "more" in d && d.more;
          const back = before || page > 1;
          return (
            <>
              {label && <p className="muted">{label}</p>}
              {mine && !q.loading && recentIds && recentIds.length > 0 && (
                <div className="bulk-bar">{bulkBar(recentIds)}</div>
              )}
              {list}
              {!linkedScrobble && !("hidden" in d) && (back || more) && (
                <div className="pager">
                  {back && (
                    <Button disabled={q.loading} onClick={() => go()}>
                      {before ? t("user.latestScrobbles") : t("user.firstLibraryPage")}
                    </Button>
                  )}
                  {!before && page > 2 && d.items.length > 0 && (
                    <Button disabled={q.loading} onClick={() => go(page - 1)}>
                      {t("music.previous")}
                    </Button>
                  )}
                  {more && (
                    <Button disabled={q.loading} onClick={() => go(nextBefore ? undefined : page + 1, nextBefore)}>
                      {t("music.next")}
                    </Button>
                  )}
                </div>
              )}
            </>
          );
        }}
      </Async>
    </>
  );
}

function LibraryArtists({ items, name, rank }: { items: TopArtist[]; name: string; rank: number }) {
  const max = Math.max(1, ...items.map((i) => i.playcount));
  if (!items.length) return <Empty>{t("user.nothingForPeriod")}</Empty>;
  return (
    <table className="chartlist">
      <tbody>
        {items.map((a, i) => {
          const history = t("user.artistHistoryLink", { count: a.playcount, plays: num(a.playcount), artist: a.name });
          return (
            <tr key={a.id}>
              <td className="c-rank">{rank + i}</td>
              <td className="c-art">
                <Link to={artistUrl(a.name)} tabIndex={-1}>
                  <Art image={a.image} kind="artist" />
                </Link>
              </td>
              <td className="c-name">
                <Link className="strong" to={artistUrl(a.name)}>
                  {a.name}
                </Link>
              </td>
              <td className="c-bar">
                <Link
                  className="bar"
                  to={`${userUrl(name)}/library/music/${enc(a.name)}`}
                  aria-label={history}
                  title={history}
                >
                  <span style={{ width: `${(a.playcount / max) * 100}%` }} />
                  <b>{num(a.playcount)}</b> <em>{t("user.scrobblesWord", { count: a.playcount })}</em>
                </Link>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function LibraryArtist({ name, artist }: { name: string; artist: string }) {
  const q = useApi<UserArtistLibrary>(`/user/library/artist${qs({ name, artist })}`);
  return (
    <Async q={q}>
      {(d) => (
        <>
          <div className="toolbar">
            <h2>
              <Link to={`${userUrl(name)}/library/artists`}>{t("user.library")}</Link> /{" "}
              <Link to={artistUrl(d.artist.name)}>{d.artist.name}</Link>
            </h2>
          </div>
          {d.counts.playcount === 0 ? (
            <Empty>{tx("user.notScrobbledArtist", { name: <Username name={name} />, artist: d.artist.name })}</Empty>
          ) : (
            <>
              <div className="stats boxed">
                <Stat label={t("user.statScrobbles")} value={num(d.counts.playcount)} />
                <Stat label={t("user.statAlbums")} value={num(d.counts.albums)} />
                <Stat label={t("user.statTracks")} value={num(d.counts.tracks)} />
                <Stat label={t("user.firstScrobbled")} value={date(d.first ?? 0)} />
              </div>
              <Section title={t("user.scrobblesLastYear")}>
                <BarChart data={weekTrend(d.trend)} height={120} every={8} />
              </Section>
              <div className="cols">
                <div className="main">
                  <Section title={t("user.statTracks")}>
                    <TrackList items={d.tracks} rank={1} count="playcount" showArtist={false} />
                  </Section>
                </div>
                <aside className="side">
                  <Section title={t("user.statAlbums")}>
                    <Grid
                      kind="album"
                      cols={2}
                      items={d.albums}
                      sub={(a) => t("user.scrobbleCount", { count: a.playcount })}
                    />
                  </Section>
                </aside>
              </div>
            </>
          )}
        </>
      )}
    </Async>
  );
}

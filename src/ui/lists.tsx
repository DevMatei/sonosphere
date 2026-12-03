import { HeartIcon, StarIcon, DiscIcon, MusicIcon, ThumbsDownIcon, CheckIcon, PlusIcon } from "../icons";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Button } from "../kit";
import { Link, useNavigate } from "react-router-dom";
import {
  ago,
  albumUrl,
  api,
  artistUrl,
  dateTime,
  dur,
  num,
  invalidateMatching,
  tagUrl,
  trackUrl,
  useAuth,
  userUrl,
} from "../lib";
import { PlayButton, type PTrack } from "../player";
import { Art, Empty, Avatar } from "./base";
import { CountryLabel } from "./country-label";
import { UserLabels } from "./user-labels";
import { Username } from "./username";
import { t, tx } from "../i18n";
import type { ChartTag } from "../../shared/home";
import type { Loved, TopAlbum, TopArtist, TopTrack } from "../../shared/listening";
import type {
  ArtistRecommendationReason,
  DislikeKind,
  Recommendation,
  RecommendationReason,
  RecommendedAlbum,
  RecommendedTrack,
} from "../../shared/recommend";
import type { TagCount } from "../../shared/tags";
import type { FollowResult, PublicUser } from "../../shared/users";

export function LoveButton({
  track,
  loved,
  onChange,
  hero,
}: {
  track: { id?: number; trackId?: number; artist: string; title: string };
  loved: boolean | number;
  onChange?: (v: boolean) => void;
  hero?: boolean;
}) {
  const { me } = useAuth();
  const nav = useNavigate();
  const [on, setOn] = useState(!!loved);
  useEffect(() => setOn(!!loved), [loved]);
  const toggle = () => {
    if (!me) return nav("/login");
    const next = !on;
    setOn(next);
    api<Loved>("/love", { body: { artist: track.artist, track: track.title, loved: next } }).then(
      () => {
        onChange?.(next);
      },
      () => setOn(!next)
    );
  };
  return (
    <Button
      kind={(hero ? "btn ghost sq love" : "love") + (on ? " on" : "")}
      aria-pressed={on}
      aria-label={on ? t("user.unloveTrack") : t("user.loveTrack")}
      title={on ? t("user.unlove") : t("user.love")}
      onClick={toggle}
    >
      <HeartIcon on={on} />
    </Button>
  );
}

type Row = {
  id?: number;
  trackId?: number;
  title: string;
  artist: string;
  album?: string | null;
  image?: string | null;
  duration?: number;
  playcount?: number;
  listeners?: number;
  loved?: number | boolean;
  playedAt?: number;
  position?: number;
};
/** A row as `actions` sees it: one of the items, or the "scrobbling now" row put in front of them. */
export type TrackRow<R extends Row> = (R & { _np?: false }) | (Row & { _np: true });
export function TrackList<R extends Row>({
  items,
  count,
  rank,
  time,
  showArtist = true,
  showDuration,
  nowPlaying,
  actions,
  description,
  timeActions,
  rowId,
  onSelect,
  numbered,
  compact,
  countLink,
}: {
  items: R[];
  count?: "playcount" | "listeners";
  rank?: number;
  time?: boolean;
  showArtist?: boolean;
  showDuration?: boolean;
  nowPlaying?: Row | null;
  actions?: (row: TrackRow<R>) => ReactNode;
  description?: (row: R) => ReactNode;
  timeActions?: (row: R) => ReactNode;
  rowId?: (row: R) => string;
  onSelect?: (row: R, e: { shiftKey: boolean }) => void;
  numbered?: boolean;
  compact?: boolean;
  countLink?: (row: R) => CountLink;
}) {
  const rows = useMemo<TrackRow<R>[]>(
    () => (nowPlaying ? [{ ...nowPlaying, _np: true }, ...items] : items),
    [items, nowPlaying]
  );
  const max = useMemo(() => (count ? items.reduce((m, i) => Math.max(m, i[count] || 0), 1) : 1), [items, count]);
  const queue = useMemo<PTrack[]>(
    () =>
      rows.map((r) => ({
        title: r.title,
        artist: r.artist,
        album: r.album,
        image: r.image,
        duration: r.duration,
      })),
    [rows]
  );
  const body = useMemo(
    () =>
      rows.map((r, i) => (
        <TrackListRow
          key={(r._np ? undefined : rowId?.(r)) ?? r.id ?? `${r.artist}-${r.title}-${i}`}
          row={r}
          index={i}
          queue={queue}
          max={max}
          count={count}
          rank={rank}
          time={time}
          showArtist={showArtist}
          showDuration={showDuration}
          nowPlaying={nowPlaying}
          actions={actions}
          description={description}
          timeActions={timeActions}
          rowId={rowId}
          onSelect={onSelect}
          numbered={numbered}
          compact={compact}
          countLink={r._np ? undefined : countLink?.(r)}
        />
      )),
    [
      rows,
      queue,
      max,
      count,
      rank,
      time,
      showArtist,
      showDuration,
      nowPlaying,
      actions,
      description,
      timeActions,
      rowId,
      onSelect,
      numbered,
      compact,
      countLink,
    ]
  );
  if (!rows.length) return <Empty>{t("user.noTracks")}</Empty>;
  return (
    <table className={compact ? "chartlist slim" : "chartlist"}>
      <thead className="sr-only">
        <tr>
          {(rank !== undefined || numbered) && (
            <th scope="col">{numbered ? t("user.colPosition") : t("user.colRank")}</th>
          )}
          <th scope="col">{t("user.colPlayback")}</th>
          <th scope="col">{t("user.colArtwork")}</th>
          {!compact && <th scope="col">{t("user.love")}</th>}
          <th scope="col">{t("user.colTrack")}</th>
          {showDuration && <th scope="col">{t("user.colDuration")}</th>}
          {actions && <th scope="col">{t("user.colActions")}</th>}
          {count && <th scope="col">{count === "listeners" ? t("user.colListeners") : t("user.statScrobbles")}</th>}
          {time && <th scope="col">{t("user.colPlayed")}</th>}
        </tr>
      </thead>
      <tbody>{body}</tbody>
    </table>
  );
}

export function TrackListRow<R extends Row>({
  row: r,
  index: i,
  queue,
  max,
  count,
  rank,
  time,
  showArtist = true,
  showDuration,
  nowPlaying,
  actions,
  description,
  timeActions,
  rowId,
  onSelect,
  numbered,
  compact,
  countLink,
}: {
  row: TrackRow<R>;
  index: number;
  queue: PTrack[];
  max: number;
  count?: "playcount" | "listeners";
  rank?: number;
  time?: boolean;
  showArtist?: boolean;
  showDuration?: boolean;
  nowPlaying?: Row | null;
  actions?: (row: TrackRow<R>) => ReactNode;
  description?: (row: R) => ReactNode;
  timeActions?: (row: R) => ReactNode;
  rowId?: (row: R) => string;
  onSelect?: (row: R, e: { shiftKey: boolean }) => void;
  numbered?: boolean;
  compact?: boolean;
  countLink?: CountLink;
}) {
  return (
    <tr
      id={r._np ? undefined : rowId?.(r)}
      className={r._np ? "now" : onSelect ? "selectable" : ""}
      onMouseDownCapture={
        onSelect && !r._np
          ? (e) => {
              if (e.button !== 0) return;
              const target = e.target as Element;
              // In-app links navigate on mousedown, before the selection click.
              if (target.closest("a")) e.preventDefault();
              // Shift-click must not highlight row text while range-selecting; leave controls alone.
              else if (e.shiftKey && !target.closest("button, input, label")) e.preventDefault();
            }
          : undefined
      }
      onClickCapture={
        onSelect && !r._np
          ? (e) => {
              if ((e.target as Element).closest("button, input, label")) return;
              e.preventDefault();
              e.stopPropagation();
              onSelect(r, { shiftKey: e.shiftKey });
            }
          : undefined
      }
      onContextMenu={
        timeActions && !r._np
          ? (e) => {
              if (e.defaultPrevented) return;
              const trigger = e.currentTarget.querySelector<HTMLElement>("[data-scrobble-context-trigger]");
              if (!trigger) return;
              e.preventDefault();
              // ContextMenu cannot wrap table rows, so forward their cursor coordinates.
              trigger.dispatchEvent(
                new MouseEvent("contextmenu", {
                  bubbles: true,
                  cancelable: true,
                  clientX: e.clientX,
                  clientY: e.clientY,
                  detail: e.detail,
                  button: 2,
                })
              );
            }
          : undefined
      }
    >
      {(rank !== undefined || numbered) && (
        <td className="c-rank">{numbered ? r.position : rank! + i - (nowPlaying ? 1 : 0)}</td>
      )}
      <td className="c-play">
        <PlayButton queue={queue} index={i} />
      </td>
      <td className="c-art">
        <Link
          to={r.album ? albumUrl(r.artist, r.album) : trackUrl(r.artist, r.title)}
          aria-label={r.album || r.title}
          tabIndex={-1}
        >
          <Art image={r.image} />
        </Link>
      </td>
      {!compact && (
        <td className="c-love">
          <LoveButton track={r} loved={!!r.loved} />
        </td>
      )}
      <td className="c-name">
        <Link className="strong" to={trackUrl(r.artist, r.title)}>
          {r.title}
        </Link>
        {showArtist && (
          <Link className="muted" to={artistUrl(r.artist)}>
            {r.artist}
          </Link>
        )}
        {!r._np && description?.(r)}
      </td>
      {showDuration && <td className="c-dur">{dur(r.duration || 0)}</td>}
      {actions && <td className="c-actions">{actions(r)}</td>}
      {count && (
        <CountCell
          value={r[count] || 0}
          max={max}
          unit={unitWord(count, r[count] || 0)}
          plain={compact}
          link={countLink}
        />
      )}
      {time && (
        <td className="c-time">
          <div className="track-tail">
            {r._np ? (
              <span className="np">
                {t("user.scrobblingNow")}{" "}
                <i className="eq">
                  <i />
                  <i />
                  <i />
                </i>
              </span>
            ) : (
              <>
                <span className="track-time" title={dateTime(r.playedAt!)}>
                  {ago(r.playedAt!)}
                </span>
                {timeActions && <div className="track-time-actions">{timeActions(r)}</div>}
              </>
            )}
          </div>
        </td>
      )}
    </tr>
  );
}

type RankCount = "playcount" | "listeners" | "count";
function unitWord(count: RankCount, value: number) {
  if (count === "listeners") return t("user.listenersWord", { count: value });
  if (count === "count") return t("user.taggingsWord", { count: value });
  return t("user.scrobblesWord", { count: value });
}

type CountLink = { to: string; label: string };

function CountCell({
  value,
  max,
  unit,
  plain,
  link,
}: {
  value: number;
  max: number;
  unit: string;
  plain?: boolean;
  link?: CountLink;
}) {
  const text = (
    <>
      {num(value)} {unit}
    </>
  );
  if (plain) {
    return (
      <td className="c-count">
        {link ? (
          <Link to={link.to} aria-label={link.label}>
            {text}
          </Link>
        ) : (
          text
        )}
      </td>
    );
  }
  const bar = (
    <>
      <span style={{ width: `${(value / max) * 100}%` }} />
      <b>{num(value)}</b> <em>{unit}</em>
    </>
  );
  return (
    <td className="c-bar">
      {link ? (
        <Link className="bar" to={link.to} aria-label={link.label}>
          {bar}
        </Link>
      ) : (
        <span className="bar">{bar}</span>
      )}
    </td>
  );
}

type RankItem = TopArtist | TopAlbum | TopTrack | TagCount | ChartTag;
function rankValue(r: RankItem, count: RankCount) {
  if (count === "count") return ("count" in r ? r.count : 0) || 0;
  if (count === "playcount") return ("playcount" in r ? r.playcount : 0) || 0;
  return ("listeners" in r ? r.listeners : 0) || 0;
}
function rankUrl(kind: "artist" | "album" | "tag", name: string, artist: string) {
  if (kind === "artist") return artistUrl(name);
  if (kind === "tag") return tagUrl(name);
  return albumUrl(artist, name);
}
export function RankList<R extends RankItem>({
  items,
  kind,
  rank = 1,
  count = kind === "tag" ? "count" : "playcount",
  compact,
  countLink,
}: {
  items: R[];
  kind: "artist" | "album" | "tag";
  rank?: number;
  count?: RankCount;
  compact?: boolean;
  countLink?: (row: R) => CountLink;
}) {
  const max = Math.max(1, ...items.map((i) => rankValue(i, count)));
  if (!items.length) return <Empty>{t("user.nothingForPeriod")}</Empty>;
  return (
    <table className={compact ? "chartlist slim" : "chartlist"}>
      <tbody>
        {items.map((r, i) => {
          const name = "title" in r ? r.title : r.name;
          const artist = "artist" in r ? r.artist : "";
          const image = "image" in r ? r.image : null;
          const to = rankUrl(kind, name, artist);
          return (
            <tr key={"id" in r ? r.id : r.name}>
              <td className="c-rank">{rank + i}</td>
              {kind !== "tag" && (
                <td className={kind === "artist" ? "c-art round" : "c-art"}>
                  <Link to={to} tabIndex={-1}>
                    <Art image={image} kind={kind} />
                  </Link>
                </td>
              )}
              <td className="c-name">
                <Link className="strong" to={to}>
                  {name}
                </Link>
                {kind === "album" && (
                  <Link className="muted" to={artistUrl(artist)}>
                    {artist}
                  </Link>
                )}
              </td>
              <CountCell
                value={rankValue(r, count)}
                max={max}
                unit={unitWord(count, rankValue(r, count))}
                plain={compact}
                link={countLink?.(r)}
              />
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

type CardKind = "artist" | "album";
type CardItem =
  | { id?: number; name: string; image?: string | null; listeners?: number }
  | { id?: number; title: string; artist: string; image?: string | null; listeners?: number };
const cardName = (it: CardItem) => ("name" in it ? it.name : it.title);
const listeners = (count: number) => t("user.listenerCount", { count });

function MediaCard({ kind, item, sub, below }: { kind: CardKind; item: CardItem; sub?: ReactNode; below?: boolean }) {
  const name = cardName(item);
  const artist = "artist" in item ? item.artist : "";
  const to = kind === "artist" ? artistUrl(name) : albumUrl(artist, name);
  if (below) {
    let caption = sub;
    if (!caption && item.listeners != null) caption = <span>{listeners(item.listeners)}</span>;
    else if (!caption && kind === "album") caption = <span>{artist}</span>;
    return (
      <Link className={`mcard ${kind}`} to={to}>
        <Art image={item.image} kind={kind} />
        <strong>{name}</strong>
        {caption}
      </Link>
    );
  }
  return (
    <Link className="rcard-img" to={to}>
      <Art image={item.image} kind={kind} />
      <span className="rcard-cap">
        <strong>{name}</strong>
        {kind === "album" && <span>{artist}</span>}
        {sub ? (
          <span>{sub}</span>
        ) : (
          kind === "artist" && item.listeners != null && <span>{listeners(item.listeners)}</span>
        )}
      </span>
    </Link>
  );
}

const tiles = "tiles grid grid-cols-4 gap-0 max-[700px]:grid-cols-2";

export function Grid<T extends CardItem>({
  items,
  kind,
  sub,
  cols = 6,
  lead,
  flush,
  below,
}: {
  items: T[];
  kind: CardKind;
  sub?: (i: T) => ReactNode;
  cols?: number;
  lead?: boolean;
  flush?: boolean;
  below?: boolean;
}) {
  if (!items.length) return <Empty>{t("user.nothingYet")}</Empty>;
  if (flush) {
    return (
      <div className={tiles}>
        {items.map((it) => (
          <MediaCard key={it.id ?? cardName(it)} kind={kind} item={it} sub={sub?.(it)} />
        ))}
      </div>
    );
  }
  const style: CSSProperties & { "--cols": number } = { "--cols": cols };
  let className = "cardgrid";
  if (lead) className = "cardgrid lead";
  else if (below) className = "cardgrid below";
  return (
    <div className={className} data-cols={cols} style={style}>
      {items.map((it) => (
        <MediaCard key={it.id ?? cardName(it)} kind={kind} item={it} sub={sub?.(it)} below={below} />
      ))}
    </div>
  );
}

const REC_KIND = {
  artist: { Badge: StarIcon, color: "bg-[#f08a1c]" },
  album: { Badge: DiscIcon, color: "bg-[#2e9d5b]" },
  track: { Badge: MusicIcon, color: "bg-[#2f7fd6]" },
};
const recTitle = (kind: keyof typeof REC_KIND) => {
  if (kind === "artist") return t("user.typeArtist");
  if (kind === "album") return t("user.typeAlbum");
  return t("user.typeTrack");
};
const rec = "rec break-inside-avoid m-0 mb-5 min-[601px]:max-[900px]:mb-4 max-[600px]:mb-2.5";
const recBadge =
  "absolute z-2 end-2.5 size-[30px] rounded-[50%] grid place-items-center " +
  "text-white border-2 border-white [&_svg]:size-[15px] " +
  "max-[600px]:size-6 max-[600px]:end-1.5 max-[600px]:[&_svg]:size-3";
const recWhy =
  "m-0 py-3 pe-12 ps-3 bg-site-panel border border-site-line [border-top:0] text-[13.5px] leading-[1.4] " +
  "text-site-ink-2 [&_a]:text-site-link max-[600px]:py-2 max-[600px]:pe-[30px] max-[600px]:ps-2 max-[600px]:text-[12.5px]";
function artistReasonText(reason: ArtistRecommendationReason) {
  if (reason.kind === "neighbours") return t("user.popularWithListeners");
  if (reason.kind === "taste") return t("music.recListeningModel");
  const similar = reason.artists.map((name, i) => (
    <span key={name}>
      {i > 0 && t("user.similarJoin")}
      <Link to={artistUrl(name)}>{name}</Link>
    </span>
  ));
  return similar.length ? tx("user.similarTo", { similar }) : null;
}

export function recommendationReasonText(reason?: RecommendationReason) {
  if (!reason) return null;
  if (reason.kind === "familiarArtist") {
    return tx("music.recFromListeningArtist", { artist: <Link to={artistUrl(reason.artist)}>{reason.artist}</Link> });
  }
  if (reason.kind === "recommendedArtist") {
    const why = artistReasonText(reason.reason);
    return (
      why &&
      tx("music.recFromRecommendedArtist", {
        artist: <Link to={artistUrl(reason.artist)}>{reason.artist}</Link>,
        reason: why,
      })
    );
  }
  return artistReasonText(reason);
}

export function Dismiss({ kind, id }: { kind: DislikeKind; id: number }) {
  const [on, setOn] = useState(false);
  const pending = useRef(false);
  const toggle = async () => {
    if (pending.current) return;
    pending.current = true;
    setOn(!on);
    try {
      await api("/recommended/dismiss", { body: { kind, id, dismissed: !on } });
      invalidateMatching((path) => path.startsWith("/recommended/dismissed?"));
    } catch {
      setOn(on);
    } finally {
      pending.current = false;
    }
  };
  const label = on ? t("user.undoNotInterested") : t("user.notInterested");
  return (
    <Button
      kind={on ? "dismiss on" : "dismiss"}
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={label}
      onClick={toggle}
    >
      <ThumbsDownIcon on={on} />
    </Button>
  );
}

export function RecCard({
  kind,
  item,
}: {
  kind: "artist" | "album" | "track";
  item: Recommendation | RecommendedAlbum | RecommendedTrack;
}) {
  const why = recommendationReasonText(item.reason);
  const name = "name" in item ? item.name : item.title;
  const artist = "artist" in item ? item.artist : "";
  const album = "album" in item ? item.album : null;
  const duration = "duration" in item ? item.duration : 0;
  let to = trackUrl(artist, name);
  if (kind === "artist") to = artistUrl(name);
  else if (kind === "album") to = albumUrl(artist, name);
  const { Badge, color } = REC_KIND[kind];
  return (
    <article className={rec}>
      <div className="rec-img relative">
        <Link className="rcard-img" to={to}>
          <Art image={item.image} kind={kind === "artist" ? "artist" : "album"} />
          <span className="rcard-cap">
            <strong>
              {name}
              {kind === "track" && duration > 0 && <i> ({dur(duration)})</i>}
            </strong>
            {kind !== "artist" && <span>{artist}</span>}
            {item.listeners != null && <span>{listeners(item.listeners)}</span>}
          </span>
        </Link>
        {kind === "track" && <PlayButton queue={[{ title: name, artist, album, image: item.image, duration }]} />}
        <Dismiss kind={kind} id={item.id} />
        <span
          className={`${recBadge} ${color} ${why ? "-bottom-3.5 max-[600px]:-bottom-3" : "bottom-2 max-[600px]:bottom-1.5"}`}
          title={recTitle(kind)}
        >
          <Badge />
        </span>
      </div>
      {why && <p className={recWhy}>{why}</p>}
    </article>
  );
}
export function UserList<U extends PublicUser & { playcount?: number }>({
  items,
  extra,
  avatar = 56,
}: {
  items: U[];
  extra?: (u: U) => ReactNode;
  avatar?: number;
}) {
  if (!items.length) return <Empty>{t("user.noOneHere")}</Empty>;
  return (
    <ul className="userlist">
      {items.map((u) => (
        <li key={u.username}>
          <Avatar user={u} size={avatar} />
          <div className="grow">
            <span className="userlist-name">
              <Link className="strong" to={userUrl(u.username)}>
                <Username user={u} />
              </Link>
              <UserLabels name={u.username} />
            </span>
            {(u.realname || u.country) && (
              <span className="muted small">
                {u.realname}
                {u.realname && u.country && " · "}
                {u.country && <CountryLabel country={u.country} />}
              </span>
            )}
            {extra?.(u)}
          </div>
          {u.playcount !== undefined && (
            <span className="muted small nowrap">{t("user.scrobbleCount", { count: u.playcount })}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
export function FollowButton({
  username,
  following,
  onChange,
}: {
  username: string;
  following: boolean;
  onChange?: (v: boolean) => void;
}) {
  const { me } = useAuth();
  const nav = useNavigate();
  const [on, setOn] = useState(following);
  const pending = useRef(false);
  useEffect(() => setOn(following), [following]);
  if (me?.username === username) return null;
  const toggle = () => {
    if (!me) return nav("/login");
    if (pending.current) return;
    pending.current = true;
    const next = !on;
    setOn(next);
    api<FollowResult>("/follow", { body: { username, follow: next } })
      .then(
        () => onChange?.(next),
        () => setOn(!next)
      )
      .finally(() => {
        pending.current = false;
      });
  };
  return (
    <Button kind={on ? "btn ghost" : "btn"} onClick={toggle}>
      {on ? (
        <>
          <CheckIcon /> {t("user.following")}
        </>
      ) : (
        <>
          <PlusIcon /> {t("user.follow")}
        </>
      )}
    </Button>
  );
}

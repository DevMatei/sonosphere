import {
  CloseIcon,
  ScrobbleIcon,
  PrevIcon,
  PauseIcon,
  PlayIcon,
  NextIcon,
  CheckIcon,
  ChevDownIcon,
  DotsSixVertical,
} from "./icons";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Context,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { Button } from "./kit";
import { t, type MessageKey } from "./i18n";
import { Link, useNavigate } from "react-router-dom";
import { api, artistUrl, imageUrl, mergeProfile, qs, trackUrl, useAuth } from "./lib";
import { errorText } from "./ui/base";
import { Mark } from "./ui/brand";
import { ImageWithFallback } from "./ui/image";
import { logger } from "../shared/log";
import type { Ok } from "../shared/auth";
import type { ProfileSaved } from "../shared/account";
import type { ScrobbleResponse } from "../shared/listening";
import { isPlaybackSource, PLAYBACK_SOURCES, type PlaybackSource } from "../shared/playback";
import type { Station as StationReply } from "../shared/stations";
import type { SpotifyStatus } from "../shared/spotify";
import type { MusicAuth, MusicSource, MusicStatus } from "../shared/music";
import type { VideoLookup, VideoLookupMode } from "../shared/video";
import {
  artId,
  isTrack,
  openSpotify,
  resetSpotifyToken,
  type SdkState,
  type SdkTrack,
  type SpotifyOut,
} from "./spotify";
import { musicAlbumUrl, musicCoverUrl, musicDirectAllowed, musicMatches, musicStreamUrl } from "./music";

export type PTrack = { title: string; artist: string; album?: string | null; image?: string | null; duration?: number };
const videoPath = (track: PTrack, mode?: VideoLookupMode) =>
  `/video${qs({ artist: track.artist, track: track.title, mode })}`;
/** "saved": restored after a reload, waiting for a press of play (browsers don't let pages autoplay). */
type Status = "finding" | "ready" | "missing" | "saved";
/** Whether play/pause acts on the current track rather than starting it afresh. */
const live = (s: Status) => s === "ready" || s === "saved";
/** `path` is the API request that returns the next batch of tracks. */
type Station = { path: string; title: string };
type Progress = { position: number; length: number };
type ProgressStore = {
  get: () => Progress;
  set: (position: number, length: number) => void;
  subscribe: (listener: () => void) => () => void;
};
type State = {
  queue: PTrack[];
  index: number;
  playing: boolean;
  status: Status;
  videoId: string | null;
  spotify: { id: string; art: string | null } | null;
  source: PlaybackSource | null;
  music: { direct: boolean; albumUrl: string; cover: string | null } | null;
  position: number;
  length: number;
  scrobbled: boolean;
  station: Station | null;
};
const empty: State = {
  queue: [],
  index: -1,
  playing: false,
  status: "finding",
  videoId: null,
  spotify: null,
  source: null,
  music: null,
  position: 0,
  length: 0,
  scrobbled: false,
  station: null,
};

export const playerStorageKey = (userId: number | null) => `spin:player:${userId ?? "guest"}`;
type SavedPlayback = {
  index: number;
  station: Station | null;
  position: number;
  length: number;
  source?: PlaybackSource | null;
  art?: string | null;
  videoId?: string | null;
  music?: { direct: boolean; albumUrl: string; cover?: string | null } | null;
};
type SavedQueue = SavedPlayback & { queue: PTrack[]; revision?: string };
type QueueCache = {
  queue: PTrack[];
  from: number;
  to: number;
  payload: string;
  revision: string;
};
/** Spotify's cover from before the reload, shown while the status is "saved". */
let savedArt: string | null = null;
let saveFailed = false;
let loadFailed = false;
const log = logger("player");

function loadSaved(userId: number | null, cache: { current: QueueCache | null }): State {
  cache.current = null;
  savedArt = null;
  try {
    const key = playerStorageKey(userId);
    const base = JSON.parse(localStorage.getItem(key) || "null") as SavedQueue | null;
    loadFailed = false;
    if (!base || !Array.isArray(base.queue) || !base.queue[base.index]) return empty;
    let v: SavedPlayback = base;
    if (typeof base.revision === "string") {
      cache.current = {
        queue: base.queue,
        from: 0,
        to: base.queue.length,
        payload: JSON.stringify(base.queue),
        revision: base.revision,
      };
      try {
        const playback = JSON.parse(localStorage.getItem(`${key}:playback`) || "null") as
          | (SavedPlayback & { revision: string })
          | null;
        if (playback?.revision === base.revision && Number.isInteger(playback.index) && base.queue[playback.index]) {
          v = playback;
        }
      } catch {
        // The queue record also holds the playback state from when it was written.
      }
    }
    savedArt = typeof v.art === "string" && /^[0-9a-f]{32}$/.test(v.art) ? v.art : null;
    return {
      ...empty,
      queue: base.queue,
      index: v.index,
      station: v.station,
      status: "saved",
      source: isPlaybackSource(v.source) ? v.source : null,
      videoId: typeof v.videoId === "string" ? v.videoId : null,
      music:
        v.music && typeof v.music.albumUrl === "string"
          ? {
              direct: !!v.music.direct,
              albumUrl: v.music.albumUrl,
              cover: typeof v.music.cover === "string" ? v.music.cover : null,
            }
          : null,
      position: Number(v.position) || 0,
      length: Number(v.length) || 0,
    };
  } catch (e) {
    if (!loadFailed) {
      loadFailed = true;
      log.debug("could not load player state", { userId, error: e });
    }
    return empty;
  }
}

function save(s: State, userId: number | null, at: Progress, cache: { current: QueueCache | null }) {
  try {
    const key = playerStorageKey(userId);
    const playbackKey = `${key}:playback`;
    if (!s.queue[s.index]) {
      localStorage.removeItem(key);
      cache.current = null;
      localStorage.removeItem(playbackKey);
      saveFailed = false;
      return;
    }
    const from = Math.max(0, s.index - 20);
    const to = Math.min(s.queue.length, s.index + 80);
    const v: SavedPlayback = {
      index: s.index - from,
      station: s.station,
      position: at.position,
      length: at.length,
      source: s.source,
      art: s.spotify?.art ?? (s.status === "saved" ? savedArt : null),
      videoId: s.videoId,
      music: s.music,
    };
    const previous = cache.current;
    if (!previous || previous.queue !== s.queue || previous.from !== from || previous.to !== to) {
      const tracks = s.queue.slice(from, to).map(({ title, artist, album, image, duration }) => ({
        title,
        artist,
        album: album ?? undefined,
        image: image ?? undefined,
        duration,
      }));
      const payload = JSON.stringify(tracks);
      if (!previous || payload !== previous.payload) {
        const revision = crypto.getRandomValues(new Uint32Array(4)).join("-");
        localStorage.setItem(key, JSON.stringify({ ...v, queue: tracks, revision }));
        cache.current = { queue: s.queue, from, to, payload, revision };
        saveFailed = false;
        return;
      }
      cache.current = { ...previous, queue: s.queue, from, to };
    }
    localStorage.setItem(playbackKey, JSON.stringify({ ...v, revision: previous.revision }));
    saveFailed = false;
  } catch (e) {
    if (saveFailed) return;
    saveFailed = true;
    log.debug("could not save player state", { userId, error: e });
  }
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

type PlayerActions = {
  play: (q: PTrack[], i?: number, at?: number) => void;
  playStation: (path: string) => Promise<void>;
  toggle: () => void;
  seek: (sec: number) => void;
};
type Player = PlayerActions & {
  state: State;
  isCurrent: (t: PTrack) => boolean;
};
/** What a list button needs: changes with the track or playback, not with every progress tick. */
type Now = { track: PTrack | undefined; playing: boolean; status: Status; station: Station | null };
const ActionsCtx = createContext<PlayerActions | null>(null);
const StateCtx = createContext<State | null>(null);
const NowCtx = createContext<Now | null>(null);
const ProgressCtx = createContext<ProgressStore | null>(null);
const progressStore = (position: number, length: number): ProgressStore => {
  let value = { position, length };
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (position, length) => {
      if (position === value.position && length === value.length) return;
      value = { position, length };
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
const useRequired = <T,>(ctx: Context<T | null>) => {
  const value = useContext(ctx);
  if (!value) throw new Error("The player is used outside <PlayerProvider>");
  return value;
};
const same = (a?: PTrack, b?: PTrack) => !!a && !!b && a.title === b.title && a.artist === b.artist;
export const usePlayer = (): Player => {
  const state = useRequired(StateCtx);
  const actions = useRequired(ActionsCtx);
  return { ...actions, state, isCurrent: (t) => same(state.queue[state.index], t) };
};
export const useProgress = (): Progress => {
  const store = useRequired(ProgressCtx);
  return useSyncExternalStore(store.subscribe, store.get, store.get);
};

type Availability = Record<PlaybackSource, boolean | null>;
const unknownSources: Availability = { youtube: true, music: null, spotify: null };
const guestSources: Availability = { youtube: true, music: false, spotify: false };
const usable = (order: PlaybackSource[], available: Availability) => order.filter((s) => available[s] !== false);

// The parts of the YouTube IFrame API used here (no @types package is installed).
type YTPlayer = {
  loadVideoById(id: string, startSeconds?: number): void;
  stopVideo(): void;
  destroy(): void;
  pauseVideo(): void;
  playVideo(): void;
  seekTo(sec: number, allowSeekAhead: boolean): void;
  getDuration(): number;
  getCurrentTime(): number;
  getPlayerState(): number;
};
type YTOptions = {
  videoId: string;
  width: string;
  height: string;
  host: string;
  playerVars: Record<string, number>;
  events: { onReady: () => void; onStateChange: (e: { data: number }) => void; onError: () => void };
};
type YTApi = {
  Player: new (el: HTMLElement, opts: YTOptions) => YTPlayer;
  PlayerState: { ENDED: number; PLAYING: number; PAUSED: number };
};
declare global {
  interface Window {
    YT?: YTApi;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiReady: Promise<YTApi> | null = null;
function loadYouTube(): Promise<YTApi> {
  return (apiReady ??= new Promise((resolve) => {
    const w = window;
    if (w.YT?.Player) return resolve(w.YT);
    const prev = w.onYouTubeIframeAPIReady;
    w.onYouTubeIframeAPIReady = () => {
      prev?.();
      if (w.YT) resolve(w.YT);
    };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(s);
  }));
}

type SpotifyLink = {
  out: SpotifyOut | null;
  opening: Promise<SpotifyOut | null> | null;
  owner: number | undefined;
  off: boolean;
  uri: string;
  moved: boolean;
  /** the track we last started, until Spotify confirms it paused */
  played: string;
  /** playing something started from another Spotify app */
  external: boolean;
};

const newSpotifyLink = (owner?: number): SpotifyLink => ({
  out: null,
  opening: null,
  owner,
  off: false,
  uri: "",
  moved: false,
  played: "",
  external: false,
});

const trackKey = (t: PTrack) => `${t.artist}\n${t.title}`.toLowerCase();
const SPOTIFY_IDLE_MS = 5 * 60_000;

export function PlayerProvider({ children }: { children: ReactNode }) {
  const { me, setMe } = useAuth();
  const userId = me?.id ?? null;
  const owner = useRef({ id: userId });
  const savedQueue = useRef<QueueCache | null>(null);
  const [state, setState] = useState<State>(() => loadSaved(userId, savedQueue));
  const [progress] = useState(() => progressStore(state.position, state.length));
  const [seekCount, setSeekCount] = useState(0);
  const [embedBlocked, setEmbedBlocked] = useState<string | null>(null);
  const ref = useRef(state);
  ref.current = state;
  const meRef = useRef(me);
  meRef.current = me;
  const yt = useRef<YTPlayer | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const mount = useRef<HTMLDivElement>(null);
  const run = useRef({ token: 0, listened: 0, startedAt: 0, nextTry: 0 });
  const lookup = useRef<AbortController | null>(null);
  const [order, setOrder] = useState<PlaybackSource[]>(me?.playbackOrder ?? [...PLAYBACK_SOURCES]);
  const orderRef = useRef(order);
  const orderSave = useRef<{ confirmed: PlaybackSource[]; pending: PlaybackSource[] | null; busy: boolean }>({
    confirmed: order,
    pending: null,
    busy: false,
  });
  orderRef.current = order;
  const [checked, setChecked] = useState<{ userId: number; sources: Availability } | null>(null);
  const [requestedFor, setRequestedFor] = useState<number | null>(null);
  const available = !me ? guestSources : checked && checked.userId === me.id ? checked.sources : unknownSources;
  const availableRef = useRef(available);
  availableRef.current = available;
  const [sourceCheck, setSourceCheck] = useState(0);
  const requestSources = () => {
    if (meRef.current) setRequestedFor(meRef.current.id);
  };
  const musicAuthRef = useRef<{ userId: number; pending: Promise<MusicAuth | null> } | null>(null);
  const directOff = useRef(false);
  // videos still to try for this track: some can't be embedded
  const cands = useRef<string[]>([]);
  const station = useRef<(Station & { loading: boolean }) | null>(
    state.station && { ...state.station, loading: false }
  );
  const stationRequest = useRef<AbortController | null>(null);
  // where to start the track: after a reload, or where the source that failed left off
  const from = useRef(0);
  // tries the current track's next source when the one playing it fails
  const fallBack = useRef(() => {});

  const sp = useRef(newSpotifyLink(me?.id));
  const spotifyPoll = useRef<SpotifyLink | null>(null);
  const closeSpotify = (owner = meRef.current?.id) => {
    const previous = sp.current;
    const link = newSpotifyLink(owner);
    if (owner === previous.owner) link.off = previous.off;
    sp.current = link;
    previous.out?.close();
  };

  useEffect(
    () => () => {
      lookup.current?.abort();
      stationRequest.current?.abort();
      run.current.token++;
      fallBack.current = () => {};
      audio.current?.pause();
      try {
        yt.current?.destroy?.();
      } catch (e) {
        log.debug("could not destroy YouTube player", { error: e });
      }
      yt.current = null;
    },
    []
  );

  // Playback sent to this device from another Spotify app takes over the player.
  const adopt = (cur: SdkTrack & { id: string }, artist: string, st: SdkState) => {
    const s = sp.current;
    lookup.current?.abort();
    lookup.current = null;
    run.current.token++;
    fallBack.current = () => {};
    try {
      yt.current?.stopVideo?.();
    } catch (e) {
      log.debug("could not stop YouTube playback", { error: e });
    }
    station.current = null;
    s.uri = cur.uri;
    s.played = cur.uri;
    s.external = true;
    const track = { title: cur.name, artist, album: cur.album.name, duration: Math.round(st.duration / 1000) };
    progress.set(st.position / 1000, st.duration / 1000);
    setState({
      ...empty,
      queue: [track],
      index: 0,
      status: "ready",
      playing: true,
      spotify: { id: cur.id, art: null },
      source: "spotify",
      position: st.position / 1000,
      length: st.duration / 1000,
    });
    const url = cur.album.images[0]?.url;
    if (!url) return;
    artId(url).then((art) => {
      if (!art || sp.current !== s || s.uri !== cur.uri) return;
      setState((v) => (v.spotify ? { ...v, spotify: { ...v.spotify, art } } : v));
    });
  };

  const onSpotify = (st: SdkState) => {
    const s = sp.current;
    const cur = st.track_window.current_track;
    if (st.paused) s.played = "";
    const artist = cur?.artists[0]?.name;
    if (cur?.id && artist && cur.type === "track" && !st.paused && !isTrack(cur, s.uri) && !isTrack(cur, s.played)) {
      adopt({ ...cur, id: cur.id }, artist, st);
      return;
    }
    if (!ref.current.spotify || !s.uri) return;
    const mine = isTrack(cur, s.uri);
    if (mine && st.position > 0) s.moved = true;
    // Only one track is queued, so Spotify stops at its end: back at 0, paused, with our track current or just gone.
    const justGone = st.track_window.previous_tracks.some((t) => isTrack(t, s.uri));
    if (!s.external && st.paused && st.position === 0 && s.moved && (mine || justGone)) {
      s.uri = "";
      next();
      return;
    }
    if (mine) {
      progress.set(st.position / 1000, st.duration / 1000);
      setState((v) =>
        v.spotify ? { ...v, playing: !st.paused, position: st.position / 1000, length: st.duration / 1000 } : v
      );
    }
  };

  const spotifyFailed = () => {
    if (!ref.current.spotify) return;
    sp.current.uri = "";
    sp.current.out?.pause();
    from.current = progress.get().position;
    setState((v) => ({ ...v, spotify: null, source: null, status: "finding" }));
    fallBack.current();
  };

  const spotify = (): Promise<SpotifyOut | null> => {
    const owner = meRef.current?.id;
    if (owner === undefined || availableRef.current.spotify === false) return Promise.resolve(null);
    const s = sp.current;
    if (s.off || s.owner !== owner) return Promise.resolve(null);
    if (s.out) return Promise.resolve(s.out);
    const current = () => sp.current === s && meRef.current?.id === owner;
    const lost = () => {
      if (!current()) return;
      s.off = true;
      closeSpotify();
      spotifyFailed();
    };
    return (s.opening ??= openSpotify({
      owner: String(owner),
      current,
      state: (state) => {
        if (current()) onSpotify(state);
      },
      lost,
      failed: () => {
        if (current()) spotifyFailed();
      },
    })
      .catch(() => null)
      .then((out) => {
        if (!current()) {
          out?.close();
          return null;
        }
        s.opening = null;
        s.out = out;
        if (!out) s.off = true;
        return out;
      }));
  };
  useEffect(
    () => () => {
      closeSpotify();
      resetSpotifyToken();
    },
    []
  );

  useEffect(() => {
    if (!state.spotify || state.playing || state.status !== "ready") return;
    const link = sp.current;
    const token = run.current.token;
    const timer = setTimeout(() => {
      if (sp.current === link && run.current.token === token && !ref.current.playing) closeSpotify();
    }, SPOTIFY_IDLE_MS);
    return () => clearTimeout(timer);
  }, [state.spotify, state.playing, state.status]);

  // Which sources this account can use. Unknown while the check runs, so they are still worth trying.
  useEffect(() => {
    const bumped = () => {
      resetSpotifyToken();
      musicAuthRef.current = null;
      directOff.current = false;
      setChecked(null);
      setSourceCheck((n) => n + 1);
    };
    window.addEventListener("spin:playback-source", bumped);
    return () => window.removeEventListener("spin:playback-source", bumped);
  }, []);

  useEffect(() => {
    musicAuthRef.current = null;
    directOff.current = false;
    if (!me) return;
    orderRef.current = me.playbackOrder;
    setOrder(me.playbackOrder);
  }, [me?.id]);

  useEffect(() => {
    if (!me || requestedFor !== me.id) return;
    const userId = me.id;
    let dead = false;
    Promise.all([
      api<MusicStatus>("/music").then(
        (r) => r.connected,
        () => null
      ),
      api<SpotifyStatus>("/spotify").then(
        (r) => r.enabled && !!r.link && !r.link.broken && r.link.playback,
        () => null
      ),
    ]).then(([music, spotify]) => {
      if (dead || meRef.current?.id !== userId) return;
      setChecked({ userId, sources: { youtube: true, music, spotify } });
    });
    return () => {
      dead = true;
    };
  }, [me?.id, requestedFor, sourceCheck]);

  // A station tops itself up before it runs dry, skipping tracks heard in the last couple of batches.
  const refill = () => {
    const st = station.current;
    if (!st || st.loading) return;
    st.loading = true;
    api<StationReply>(st.path)
      .then((r) => {
        if (station.current !== st) return;
        setState((s) => {
          const recent = new Set(s.queue.slice(-60).map(trackKey));
          return { ...s, queue: [...s.queue, ...r.tracks.filter((t) => !recent.has(trackKey(t)))] };
        });
      })
      .catch((e) => {
        log.debug("could not refill station", { path: st.path, error: e });
      })
      .finally(() => {
        st.loading = false;
      });
  };

  // Kept for the page, so every track does not ask for it again.
  const musicAuth = (): Promise<MusicAuth | null> => {
    const userId = meRef.current?.id;
    if (userId === undefined) return Promise.resolve(null);
    const account = owner.current;
    const cached = musicAuthRef.current;
    if (cached?.userId === userId) return cached.pending;
    const pending: Promise<MusicAuth | null> = api<MusicAuth>("/music/auth")
      .catch(() => null)
      .then((value) => {
        if (musicAuthRef.current?.pending !== pending || owner.current !== account || meRef.current?.id !== userId)
          return null;
        if (!value) musicAuthRef.current = null;
        return value;
      });
    musicAuthRef.current = { userId, pending };
    return pending;
  };

  const loadMusicAudio = (url: string, at: number, signal?: AbortSignal): Promise<boolean> =>
    new Promise((resolve) => {
      const player = audio.current;
      if (!player || signal?.aborted) return resolve(false);
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", failed);
        player.removeEventListener("loadedmetadata", ready);
        player.removeEventListener("error", failed);
        resolve(ok);
      };
      const ready = () => {
        if (done || signal?.aborted || player.readyState < 1) return;
        if (at > 0) {
          try {
            player.currentTime = at;
          } catch (e) {
            log.debug("could not seek music playback", { position: at, error: e });
          }
        }
        finish(true);
      };
      const failed = () => finish(false);
      const timer = setTimeout(() => (player.readyState >= 1 ? ready() : finish(false)), 15_000);
      signal?.addEventListener("abort", failed, { once: true });
      player.addEventListener("loadedmetadata", ready);
      player.addEventListener("error", failed);
      player.src = url;
      player.load();
      player.play().catch((e: DOMException) => {
        if (e?.name === "NotAllowedError" && player.readyState >= 1) ready();
        else finish(false);
      });
    });

  const markMusic = (track: PTrack, direct: boolean, albumUrl: string, cover: string | null = null) => {
    const player = audio.current;
    const length = (player && Number.isFinite(player.duration) ? player.duration : 0) || track.duration || 0;
    setState((s) => ({
      ...s,
      source: "music",
      videoId: null,
      spotify: null,
      status: "ready",
      playing: !(player?.paused ?? false),
      length,
      music: { direct, albumUrl, cover },
    }));
    progress.set(progress.get().position, length);
    if (meRef.current) {
      const body = {
        artist: track.artist,
        track: track.title,
        album: track.album || "",
        duration: Math.round(length) || track.duration || 0,
      };
      api<Ok>("/nowplaying", { body }).catch((e) => {
        log.debug("could not report now playing", { artist: track.artist, track: track.title, error: e });
      });
    }
  };

  const start = (queue: PTrack[], index: number, at = 0, preferred?: PlaybackSource) => {
    const t = queue[index];
    lookup.current?.abort();
    lookup.current = null;
    // after a reload, carry on with the source the track was playing on
    const resumed = preferred ?? (ref.current.status === "saved" ? ref.current.source : null);
    const owner = meRef.current?.id;
    const token = ++run.current.token;
    const stale = () => run.current.token !== token || meRef.current?.id !== owner;
    setEmbedBlocked(null);
    from.current = at;
    run.current.listened = 0;
    run.current.nextTry = 0;
    run.current.startedAt = Math.floor(Date.now() / 1000);
    try {
      yt.current?.stopVideo?.();
    } catch (e) {
      log.debug("could not stop YouTube playback", { error: e });
    }
    sp.current.uri = "";
    sp.current.external = false;
    sp.current.out?.pause();
    const el = audio.current;
    if (el) {
      el.pause();
      el.removeAttribute("src");
      el.load();
    }

    if (!t) {
      closeSpotify();
      station.current = null;
      progress.set(0, 0);
      setState(empty);
      if (meRef.current)
        api<Ok>("/nowplaying", { body: { stop: true } }).catch((e) => {
          log.debug("could not report stopped playback", { error: e });
        });
      return;
    }
    const attempt = new AbortController();
    lookup.current = attempt;
    const { signal } = attempt;
    requestSources();
    const st = station.current;
    progress.set(at, 0);
    setState({
      ...empty,
      queue,
      index,
      position: at,
      playing: true,
      station: st && { path: st.path, title: st.title },
    });
    if (st && index >= queue.length - 3) refill();

    const playSpotify = async () => {
      const out = await spotify();
      if (!out || stale()) return false;
      const hit = await out.find(t.artist, t.title);
      if (!hit || stale() || sp.current.out !== out) return false;
      sp.current.uri = hit.uri;
      sp.current.played = hit.uri;
      sp.current.moved = false;
      const played = await out.play(hit.uri, from.current * 1000);
      if (stale() || sp.current.out !== out) return false;
      if (!played) {
        sp.current.uri = "";
        return false;
      }
      setState((s) => ({
        ...s,
        spotify: { id: hit.id, art: hit.art },
        videoId: null,
        source: "spotify",
        music: null,
        status: "ready",
        playing: true,
      }));
      return true;
    };
    const startVideo = (ids: string[]) => {
      if (!ids[0] || stale()) return false;
      cands.current = ids;
      setState((s) => ({ ...s, videoId: ids[0]!, source: "youtube", music: null, status: "ready", playing: true }));
      if (meRef.current) {
        const body = { artist: t.artist, track: t.title, album: t.album || "", duration: t.duration || 0 };
        api<Ok>("/nowplaying", { body }).catch((e) => {
          log.debug("could not report now playing", { artist: t.artist, track: t.title, error: e });
        });
      }
      return true;
    };
    let videoPending = false;
    const playVideo = async () => {
      const result = await api<VideoLookup>(videoPath(t), { signal }).catch(() => null);
      videoPending = !!result?.pending;
      return startVideo(result?.videoIds ?? []);
    };
    const waitForVideo = async () => {
      videoPending = false;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
      for (const delay of [400, 800, 1400, 2400, 3400]) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        if (stale() || deadline.aborted) return false;
        const result = await api<VideoLookup>(videoPath(t, "cache"), { signal: deadline }).catch(() => null);
        if (!result?.pending) return startVideo(result?.videoIds ?? []);
      }
      return false;
    };
    const playMusic = async () => {
      const auth = await musicAuth();
      if (stale()) return false;
      // the browser talks to the listener's server first; the proxy only steps in when that fails
      if (auth && musicDirectAllowed(auth) && !directOff.current) {
        const matches = await musicMatches(auth, t.artist, t.title).catch(() => null);
        if (stale()) return false;
        if (matches === null) directOff.current = true;
        else if (!matches.length) return false;
        else if (await loadMusicAudio(musicStreamUrl(auth, matches[0]!.id), from.current, signal)) {
          if (stale()) return false;
          markMusic(
            t,
            true,
            musicAlbumUrl(auth, matches[0]!.albumId),
            musicCoverUrl(auth, matches[0]!.albumId || matches[0]!.id)
          );
          return true;
        } else directOff.current = true;
        if (stale()) return false;
      }
      const source = await api<MusicSource>(`/music/source${qs({ artist: t.artist, track: t.title })}`, {
        signal,
      }).catch(() => null);
      if (!source || stale()) return false;
      if (!(await loadMusicAudio(source.proxy, from.current, signal))) return false;
      if (stale()) return false;
      markMusic(t, false, source.albumUrl, null);
      return true;
    };

    const players: Record<PlaybackSource, () => Promise<boolean>> = {
      youtube: playVideo,
      music: playMusic,
      spotify: playSpotify,
    };
    const baseOrder = meRef.current
      ? usable(orderRef.current, availableRef.current)
      : (["youtube"] as PlaybackSource[]);
    const chain = (resumed && isPlaybackSource(resumed) ? [resumed, ...baseOrder] : baseOrder)
      .filter((s, i, a) => a.indexOf(s) === i)
      .filter((s) => !meRef.current || availableRef.current[s] !== false);
    const tryOrder = chain.length ? chain : (["youtube"] as PlaybackSource[]);
    let trying = false;
    fallBack.current = async () => {
      if (trying) return;
      trying = true;
      try {
        for (let source = tryOrder.shift(); source; source = tryOrder.shift()) {
          let played = await players[source]().catch(() => false);
          if (stale()) return;
          if (source === "youtube" && videoPending && resumed === "youtube") played = await waitForVideo();
          if (stale()) return;
          if (!played) continue;
          if (source !== "spotify") closeSpotify();
          return;
        }
        if (videoPending && (await waitForVideo())) {
          closeSpotify();
          return;
        }
        if (stale()) return;
        closeSpotify();
        setState((s) => ({ ...s, status: "missing", playing: false, source: null }));
      } finally {
        trying = false;
      }
    };
    fallBack.current();
  };
  const next = () => start(ref.current.queue, ref.current.index + 1);
  const upcoming = state.queue[state.index + 1];
  const videoPrefetch =
    upcoming && state.source === "youtube" && state.status === "ready" ? videoPath(upcoming, "prefetch") : null;
  useEffect(() => {
    if (videoPrefetch) void api<VideoLookup>(videoPrefetch).catch(() => {});
  }, [videoPrefetch]);

  const reorder = (next: PlaybackSource[], selected?: PlaybackSource) => {
    const previous = orderRef.current;
    const viewer = meRef.current;
    if (!viewer) return;
    const s = ref.current;
    const restart = (preferred?: PlaybackSource) => {
      if (s.index >= 0) start(s.queue, s.index, live(s.status) ? progress.get().position : from.current, preferred);
    };
    if (next.join() === previous.join()) {
      if (selected && selected !== s.source) restart(selected);
      return;
    }
    orderRef.current = next;
    setOrder(next);
    const writes = orderSave.current;
    writes.pending = next;
    if (!writes.busy) {
      writes.busy = true;
      void (async () => {
        try {
          while (writes === orderSave.current && writes.pending) {
            const pending = writes.pending;
            writes.pending = null;
            if (pending.join() === writes.confirmed.join()) continue;
            try {
              const r = await api<ProfileSaved>("/me", { method: "PATCH", body: { playbackOrder: pending } });
              if (writes !== orderSave.current) return;
              writes.confirmed = r.user.playbackOrder ?? pending;
              setMe(mergeProfile(viewer, { id: viewer.id, playbackOrder: writes.confirmed }));
            } catch {
              if (writes !== orderSave.current || writes.pending) continue;
              orderRef.current = writes.confirmed;
              setOrder(writes.confirmed);
            }
          }
        } finally {
          writes.busy = false;
        }
      })();
    }
    const first = (o: PlaybackSource[]) => usable(o, availableRef.current)[0];
    if (first(next) !== first(previous) || (selected && selected !== s.source)) restart(selected ?? first(next));
  };

  // Create the embedded player once, then just swap videos in it.
  const videoToPlay = state.status === "saved" ? null : state.videoId;
  useEffect(() => {
    const id = videoToPlay;
    if (!id) return;
    const account = owner.current;
    if (yt.current?.loadVideoById) {
      yt.current.loadVideoById(id, from.current);
      return;
    }
    let dead = false;
    let ready = false;
    const fail = () => {
      if (dead || ready || owner.current !== account) return;
      const s = ref.current;
      if (s.videoId !== id || s.source !== "youtube" || s.status !== "ready") return;
      const t = s.queue[s.index];
      if (t)
        api<Ok>("/video/refused", { body: { artist: t.artist, track: t.title, ids: [id] } }).catch((e) => {
          log.debug("could not report refused video", { videoId: id, error: e });
        });
      setEmbedBlocked(id);
      cands.current = [];
      from.current = progress.get().position;
      setState((v) => ({ ...v, videoId: null, source: null, status: "finding" }));
      fallBack.current();
    };
    const timer = setTimeout(fail, 12_000);
    const started = () => {
      ready = true;
      clearTimeout(timer);
    };
    loadYouTube().then((YT) => {
      if (dead || owner.current !== account || !mount.current || yt.current) {
        clearTimeout(timer);
        return;
      }
      const el = document.createElement("div");
      mount.current.appendChild(el);
      const onStateChange = (e: { data: number }) => {
        if (owner.current !== account) return;
        if (e.data === YT.PlayerState.ENDED) next();
        else if (e.data === YT.PlayerState.PLAYING) {
          started();
          setState((s) => ({ ...s, playing: true }));
        } else if (e.data === YT.PlayerState.PAUSED) setState((s) => ({ ...s, playing: false }));
      };
      // removed, private or not embeddable: try the next candidate, then the next source
      const onError = () => {
        if (owner.current !== account) return;
        clearTimeout(timer);
        const t = ref.current.queue[ref.current.index];
        const gone = cands.current[0];
        if (t && gone) {
          const body = { artist: t.artist, track: t.title, ids: [gone] };
          api<Ok>("/video/refused", { body }).catch((e) => {
            log.debug("could not report refused video", { videoId: gone, error: e });
          });
        }
        const rest = cands.current.slice(1);
        cands.current = rest;
        if (rest[0]) return setState((s) => ({ ...s, videoId: rest[0]! }));
        setEmbedBlocked(gone ?? id);
        from.current = progress.get().position;
        setState((s) => ({ ...s, videoId: null, source: null, status: "finding" }));
        fallBack.current();
      };
      yt.current = new YT.Player(el, {
        videoId: id,
        width: "100%",
        height: "100%",
        host: "https://www.youtube-nocookie.com",
        playerVars: { autoplay: 1, playsinline: 1, rel: 0, modestbranding: 1, start: Math.floor(from.current) },
        events: {
          onReady: () => {
            if (owner.current === account) started();
          },
          onStateChange,
          onError,
        },
      });
    });
    return () => {
      dead = true;
      clearTimeout(timer);
    };
  }, [videoToPlay, state.index]);

  // Once a second while playing: move the progress line and count listening time towards a scrobble.
  useEffect(() => {
    if (!state.playing || state.status !== "ready") return;
    const account = owner.current;
    let active = true;
    const tickSpotify = async () => {
      const link = sp.current;
      if (!link.out || spotifyPoll.current === link) return;
      const token = run.current.token;
      const uri = link.uri;
      const previous = progress.get();
      spotifyPoll.current = link;
      try {
        const st = await link.out.state();
        if (
          active &&
          st &&
          sp.current === link &&
          run.current.token === token &&
          ref.current.playing &&
          ref.current.status === "ready" &&
          link.uri === uri &&
          progress.get() === previous &&
          isTrack(st.track_window.current_track, uri)
        )
          progress.set(st.position / 1000, st.duration / 1000);
      } catch (error) {
        log.debug("could not sample Spotify playback", { error });
      } finally {
        if (spotifyPoll.current === link) spotifyPoll.current = null;
      }
    };
    const tick = () => {
      if (owner.current !== account) return;
      const s = ref.current;
      const t = s.queue[s.index];
      if (!t) return;
      if (s.spotify) {
        void tickSpotify();
        return;
      }
      let length = 0;
      let position = 0;
      if (s.source === "music") {
        const player = audio.current;
        if (!player) return;
        length = (Number.isFinite(player.duration) ? player.duration : 0) || s.length || t.duration || 0;
        position = player.currentTime || 0;
      } else {
        const p = yt.current;
        if (!p?.getDuration) return;
        length = p.getDuration() || 0;
        position = p.getCurrentTime() || 0;
      }
      run.current.listened++;
      const r = run.current;
      if (
        !s.scrobbled &&
        meRef.current &&
        length > 30 &&
        r.listened >= Math.max(r.nextTry, Math.min(length / 2, 240))
      ) {
        r.nextTry = Infinity;
        const token = r.token;
        const body = {
          artist: t.artist,
          track: t.title,
          album: t.album || "",
          timestamp: r.startedAt,
          duration: Math.round(length),
          source: "player",
        };
        api<ScrobbleResponse>("/scrobble", { body })
          .then((res) => {
            if (!res.accepted || run.current.token !== token) return;
            setState((v) => ({ ...v, scrobbled: true }));
            window.dispatchEvent(new Event("spin:scrobble"));
          })
          .catch(() => {
            if (run.current.token === token) run.current.nextTry = run.current.listened + 30;
          });
      }
      progress.set(position, length);
    };
    const timer = setInterval(tick, 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [userId, state.playing, state.status, state.index, state.source]);

  const cancelSave = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (owner.current.id === userId) return;
    cancelSave.current?.();
    cancelSave.current = null;
    save(ref.current, owner.current.id, progress.get(), savedQueue);
    owner.current = { id: userId };
    lookup.current?.abort();
    lookup.current = null;
    closeSpotify(me?.id);
    resetSpotifyToken();
    run.current = { token: run.current.token + 1, listened: 0, startedAt: 0, nextTry: 0 };
    stationRequest.current?.abort();
    fallBack.current = () => {};
    cands.current = [];
    const nextOrder = me?.playbackOrder ?? [...PLAYBACK_SOURCES];
    orderSave.current = { confirmed: nextOrder, pending: null, busy: false };
    orderRef.current = nextOrder;
    setOrder(nextOrder);
    setRequestedFor(null);
    setChecked(null);
    setEmbedBlocked(null);
    const player = audio.current;
    player?.pause();
    player?.removeAttribute("src");
    player?.load();
    try {
      yt.current?.destroy?.();
    } catch (e) {
      log.debug("could not destroy YouTube player", { error: e });
    }
    yt.current = null;
    const saved = loadSaved(userId, savedQueue);
    ref.current = saved;
    station.current = saved.station && { ...saved.station, loading: false };
    from.current = saved.position;
    progress.set(saved.position, saved.length);
    setState(saved);
  }, [userId]);
  const flushSave = useCallback(() => {
    cancelSave.current?.();
    cancelSave.current = null;
    if (owner.current.id === userId) save(ref.current, userId, progress.get(), savedQueue);
  }, [userId]);
  const scheduleSave = useCallback(() => {
    if (cancelSave.current) return;
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(flushSave, { timeout: 1000 });
      cancelSave.current = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(flushSave, 0);
      cancelSave.current = () => window.clearTimeout(id);
    }
  }, [flushSave]);
  useEffect(() => {
    scheduleSave();
  }, [
    scheduleSave,
    state.queue,
    state.index,
    state.station,
    state.playing,
    state.status,
    state.source,
    state.spotify?.art,
    state.videoId,
    state.music,
    seekCount,
  ]);

  useEffect(() => {
    if (!state.playing) return;
    const timer = window.setInterval(scheduleSave, 20_000);
    return () => window.clearInterval(timer);
  }, [scheduleSave, state.playing]);

  useEffect(() => {
    const pageHide = () => {
      if (cancelSave.current || ref.current.playing) flushSave();
    };
    window.addEventListener("pagehide", pageHide);
    return () => {
      window.removeEventListener("pagehide", pageHide);
      cancelSave.current?.();
      cancelSave.current = null;
    };
  }, [flushSave]);

  const seek = (sec: number) => {
    const s = ref.current;
    if (!live(s.status)) return;
    const length = progress.get().length;
    sec = Math.max(0, Math.min(sec, length || sec));
    if (s.status === "ready") {
      if (s.spotify) sp.current.out?.seek(sec * 1000);
      else if (s.source === "music") {
        const player = audio.current;
        if (player) player.currentTime = sec;
      } else
        try {
          yt.current?.seekTo?.(sec, true);
        } catch (e) {
          log.debug("could not seek YouTube playback", { position: sec, error: e });
        }
    }
    progress.set(sec, length);
    setState((v) => ({ ...v, position: sec }));
    setSeekCount((count) => count + 1);
  };
  const toggle = () => {
    const s = ref.current;
    const position = progress.get().position;
    if (s.status === "saved") return start(s.queue, s.index, position);
    if (s.spotify) {
      if (sp.current.out) return sp.current.out.toggle();
      return start(s.queue, s.index, position, "spotify");
    }
    if (s.source === "music") {
      const player = audio.current;
      if (!player) return;
      if (s.playing) player.pause();
      else
        player.play().catch((e) => {
          log.debug("could not start audio playback", { error: e });
        });
      return;
    }
    const p = yt.current;
    if (!p?.getPlayerState) return;
    if (s.playing) p.pauseVideo();
    else p.playVideo();
  };
  const prev = () => {
    const s = ref.current;
    if (progress.get().position > 3 || s.index === 0) seek(0);
    else start(s.queue, s.index - 1);
  };
  const close = () => {
    stationRequest.current?.abort();
    start([], 0);
    const player = audio.current;
    if (player) {
      player.pause();
      player.removeAttribute("src");
      player.load();
    }
    try {
      yt.current?.destroy?.();
    } catch (e) {
      log.debug("could not destroy YouTube player", { error: e });
    }
    yt.current = null;
  };
  const audioFailed = () => {
    const s = ref.current;
    if (s.source !== "music" || s.status !== "ready") return;
    const player = audio.current;
    // clearing the element for the next track also raises an error
    if (!player?.getAttribute("src")) return;
    const track = s.queue[s.index];
    if (!track) return;
    const at = player.currentTime || progress.get().position;
    const token = run.current.token;
    player.pause();
    const giveUp = () => {
      if (run.current.token !== token) return;
      from.current = at;
      setState((v) => ({ ...v, source: null, status: "finding", playing: false }));
      fallBack.current();
    };
    if (!s.music?.direct) return giveUp();
    // the browser lost the server: try the same track through the proxy before another source
    setState((v) => ({ ...v, status: "finding", playing: false }));
    const signal = lookup.current?.signal;
    api<MusicSource>(`/music/source${qs({ artist: track.artist, track: track.title })}`, { signal })
      .then(async (source) => {
        if (run.current.token !== token) return true;
        if (!(await loadMusicAudio(source.proxy, at, signal))) return false;
        if (run.current.token !== token) return true;
        markMusic(track, false, source.albumUrl, null);
        return true;
      })
      .then((ok) => {
        if (!ok) giveUp();
      })
      .catch(giveUp);
  };
  // Actions read the latest state through refs, so one object can serve every render.
  const actions = useMemo<PlayerActions>(
    () => ({
      play: (q, i = 0, at = 0) => {
        stationRequest.current?.abort();
        station.current = null;
        start(q, i, at);
      },
      playStation: async (path) => {
        stationRequest.current?.abort();
        const request = new AbortController();
        stationRequest.current = request;
        try {
          const r = await api<StationReply>(path, { signal: request.signal });
          if (request.signal.aborted) return;
          station.current = { path, title: r.title, loading: false };
          start(r.tracks, 0);
        } catch (error) {
          if (!request.signal.aborted) throw error;
        } finally {
          if (stationRequest.current === request) stationRequest.current = null;
        }
      },
      toggle,
      seek,
    }),
    []
  );
  const track = state.queue[state.index];
  const now = useMemo<Now>(
    () => ({ track, playing: state.playing, status: state.status, station: state.station }),
    [track, state.playing, state.status, state.station]
  );
  const hasNext = state.index < state.queue.length - 1;
  const showCover =
    (state.status === "ready" && (state.spotify || state.source === "music")) || state.status === "saved";
  const cover =
    state.spotify?.art ||
    (state.status === "saved" ? savedArt : null) ||
    (state.source === "youtube" && state.videoId
      ? `https://img.youtube.com/vi/${state.videoId}/hqdefault.jpg`
      : null) ||
    state.music?.cover ||
    track?.image;
  const coverSrc = cover ? (/^https?:\/\//.test(cover) ? cover : imageUrl(cover)) : null;
  return (
    <ActionsCtx.Provider value={actions}>
      <ProgressCtx.Provider value={progress}>
        <StateCtx.Provider value={state}>
          <NowCtx.Provider value={now}>
            {children}
            <div
              className={track ? "vplayer" : "vplayer off"}
              role="region"
              aria-label={t("player.player")}
              aria-hidden={!track}
            >
              <button type="button" className="vplayer-x" aria-label={t("player.closePlayer")} onClick={close}>
                <CloseIcon />
              </button>
              <div className="vplayer-screen">
                <div
                  className="vplayer-video"
                  ref={mount}
                  style={{ visibility: state.status === "ready" && state.source === "youtube" ? "visible" : "hidden" }}
                />
                {showCover && <Cover key={`${state.index}:${state.status}:${state.spotify?.id}`} src={coverSrc} />}
                {!showCover && state.status === "missing" && embedBlocked ? (
                  <div className="vplayer-blank vplayer-blocked">
                    <p>{t("player.youtubeBlocked")}</p>
                    <a href={`https://www.youtube.com/watch?v=${embedBlocked}`} target="_blank" rel="noreferrer">
                      {t("player.watchOnYouTube")}
                    </a>
                  </div>
                ) : (
                  !showCover &&
                  state.status !== "ready" && (
                    <div className="vplayer-blank">
                      <Mark />
                    </div>
                  )
                )}
              </div>
              <audio
                ref={audio}
                preload="metadata"
                onPlay={() => {
                  if (ref.current.source === "music") setState((v) => (v.playing ? v : { ...v, playing: true }));
                }}
                onPause={() => {
                  const s = ref.current;
                  if (s.source === "music" && s.status === "ready" && !audio.current?.ended)
                    setState((v) => (v.playing ? { ...v, playing: false } : v));
                }}
                onEnded={() => {
                  if (ref.current.source === "music" && ref.current.status === "ready") next();
                }}
                onError={audioFailed}
              />
              <SeekBar enabled={live(state.status)} onSeek={seek} />
              {track && (
                <div className="vplayer-bar">
                  <div className="vplayer-meta">
                    {state.station && (
                      <small>
                        <ScrobbleIcon /> {state.station.title}
                      </small>
                    )}
                    <TrackMeta
                      track={track}
                      status={state.status}
                      scrobbled={!!me && state.scrobbled}
                      source={state.source}
                      order={order}
                      available={available}
                      canSwitch={!!me}
                      onReorder={reorder}
                      onOpenSources={requestSources}
                    />
                  </div>
                  <button
                    type="button"
                    aria-label={t("player.previousTrack")}
                    disabled={!live(state.status)}
                    onClick={prev}
                  >
                    <PrevIcon />
                  </button>
                  <button
                    type="button"
                    aria-label={state.playing ? t("player.pause") : t("player.play")}
                    disabled={!live(state.status)}
                    onClick={toggle}
                  >
                    {state.playing ? <PauseIcon /> : <PlayIcon />}
                  </button>
                  <button type="button" aria-label={t("player.nextTrack")} disabled={!hasNext} onClick={next}>
                    <NextIcon />
                  </button>
                  <ExternalLink
                    track={track}
                    spotifyId={state.spotify?.id}
                    videoId={state.videoId}
                    music={state.source === "music" ? state.music : null}
                  />
                </div>
              )}
            </div>
          </NowCtx.Provider>
        </StateCtx.Provider>
      </ProgressCtx.Provider>
    </ActionsCtx.Provider>
  );
}

const SOURCE_LABELS: Record<PlaybackSource, MessageKey> = {
  youtube: "player.sourceYouTube",
  music: "player.sourceMusic",
  spotify: "player.sourceSpotify",
};

function TrackMeta({
  track,
  status,
  scrobbled,
  source,
  order,
  available,
  canSwitch,
  onReorder,
  onOpenSources,
}: {
  track: PTrack;
  status: Status;
  scrobbled: boolean;
  source: PlaybackSource | null;
  order: PlaybackSource[];
  available: Availability;
  canSwitch: boolean;
  onReorder: (order: PlaybackSource[], selected?: PlaybackSource) => void;
  onOpenSources: () => void;
}) {
  const menu = (
    <SourceMenu
      playing={status === "ready" ? source : null}
      order={order}
      available={available}
      canSwitch={canSwitch}
      onReorder={onReorder}
      onOpenSources={onOpenSources}
    />
  );
  if (status === "missing")
    return (
      <span className="vplayer-line">
        <span className="vplayer-status">{t("player.trackUnavailable")}</span> {menu}
      </span>
    );
  if (status === "finding")
    return (
      <span className="vplayer-line">
        <span className="vplayer-status">{t("player.finding", { title: track.title })}</span> {menu}
      </span>
    );
  return (
    <>
      <Link to={trackUrl(track.artist, track.title)} className="strong">
        {track.title}
      </Link>
      <span className="vplayer-line">
        <Link to={artistUrl(track.artist)}>{track.artist}</Link>
        <span aria-hidden>·</span>
        {menu}
        {scrobbled && (
          <em>
            · <CheckIcon /> {t("player.scrobbled")}
          </em>
        )}
      </span>
    </>
  );
}

const move = <T,>(list: T[], from: number, to: number) => {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
};

function SourceMenu({
  playing,
  order,
  available,
  canSwitch,
  onReorder,
  onOpenSources,
}: {
  playing: PlaybackSource | null;
  order: PlaybackSource[];
  available: Availability;
  canSwitch: boolean;
  onReorder: (order: PlaybackSource[], selected?: PlaybackSource) => void;
  onOpenSources: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<PlaybackSource[] | null>(null);
  const [grabbed, setGrabbed] = useState<PlaybackSource | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: globalThis.PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const label = t(SOURCE_LABELS[playing ?? usable(order, available)[0] ?? "youtube"]);
  if (!canSwitch) return <span className="vplayer-source-label">{label}</span>;
  const shown = draft ?? order;
  const drop = () => {
    if (draft) onReorder(draft);
    setDraft(null);
    setGrabbed(null);
  };
  const nudge = (item: PlaybackSource) => (e: KeyboardEvent) => {
    const at = order.indexOf(item);
    const to = e.key === "ArrowUp" ? at - 1 : e.key === "ArrowDown" ? at + 1 : -1;
    if (to < 0 || to >= order.length) return;
    e.preventDefault();
    onReorder(move(order, at, to));
  };
  return (
    <span className="vplayer-source" ref={box}>
      <button
        type="button"
        className="vplayer-source-btn"
        aria-expanded={open}
        aria-label={t("player.playbackSource")}
        title={t("player.playbackSource")}
        onClick={() => {
          if (!open) onOpenSources();
          setOpen(!open);
        }}
      >
        {label} <ChevDownIcon />
      </button>
      {open && (
        <span className="vplayer-source-menu">
          <span className="vplayer-source-hint">{t("player.sourceOrderHint")}</span>
          <ol>
            {shown.map((item) => {
              const name = t(SOURCE_LABELS[item]);
              return (
                <li
                  key={item}
                  draggable={grabbed !== null}
                  onDragStart={(e) => e.dataTransfer.setData("text/plain", item)}
                  onDragOver={(e) => {
                    if (!grabbed) return;
                    e.preventDefault();
                    if (grabbed === item) return;
                    setDraft(move(shown, shown.indexOf(grabbed), shown.indexOf(item)));
                  }}
                  onDrop={(e) => e.preventDefault()}
                  onDragEnd={drop}
                  className={`vplayer-source-row${grabbed === item ? " is-grabbed" : ""}`}
                >
                  <button
                    type="button"
                    className="vplayer-source-grip"
                    aria-label={t("player.moveSource", { name })}
                    onPointerDown={() => setGrabbed(item)}
                    onPointerUp={() => setGrabbed(null)}
                    onKeyDown={nudge(item)}
                  >
                    <DotsSixVertical aria-hidden />
                  </button>
                  {available[item] === false ? (
                    <Link
                      to="/settings/applications"
                      className="vplayer-source-item setup"
                      onClick={() => setOpen(false)}
                    >
                      <span>{name}</span>
                      <small>{t("player.setUpSource")}</small>
                    </Link>
                  ) : (
                    <button
                      type="button"
                      className="vplayer-source-item"
                      onClick={() => {
                        setOpen(false);
                        onReorder([item, ...order.filter((s) => s !== item)], item);
                      }}
                    >
                      <span>{name}</span>
                      {playing === item && <CheckIcon aria-label={t("player.sourcePlaying")} />}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        </span>
      )}
    </span>
  );
}

function ExternalLink({
  track,
  spotifyId,
  videoId,
  music,
}: {
  track: PTrack;
  spotifyId?: string;
  videoId: string | null;
  music: { albumUrl: string } | null;
}) {
  if (music)
    return (
      <a
        href={music.albumUrl}
        target="_blank"
        rel="noreferrer"
        aria-label={t("player.openInMusicServer")}
        title={t("player.openInMusicServer")}
      >
        <ServerMark />
      </a>
    );
  if (spotifyId)
    return (
      <a
        href={`https://open.spotify.com/track/${spotifyId}`}
        target="_blank"
        rel="noreferrer"
        aria-label={t("player.openInSpotify")}
        title={t("player.openInSpotify")}
      >
        <SpotifyMark />
      </a>
    );
  if (videoId)
    return (
      <a
        href={`https://www.youtube.com/watch?v=${videoId}`}
        target="_blank"
        rel="noreferrer"
        aria-label={t("player.watchOnYouTube")}
        title={t("player.watchOnYouTube")}
      >
        <VideoMark />
      </a>
    );
  const search = `https://www.youtube.com/results?search_query=${encodeURIComponent(`${track.artist} ${track.title}`)}`;
  return (
    <a
      href={search}
      target="_blank"
      rel="noreferrer"
      aria-label={t("player.searchOnYouTube")}
      title={t("player.searchOnYouTube")}
    >
      <VideoMark />
    </a>
  );
}

const VideoMark = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
    <rect x="2" y="5" width="20" height="14" rx="4" fill="currentColor" />
    <path d="M10 9l5 3-5 3z" fill="#222" />
  </svg>
);

const SpotifyMark = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
    <circle cx="12" cy="12" r="10" fill="currentColor" />
    <path
      d="M7 9.5c3.5-1 7.5-.6 10.5 1M7.5 12.7c3-.8 6.2-.4 8.7 1M8 15.7c2.4-.6 4.8-.3 6.8.8"
      stroke="#222"
      strokeWidth="1.6"
      strokeLinecap="round"
      fill="none"
    />
  </svg>
);

const ServerMark = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
    <rect x="3" y="4" width="18" height="6" rx="2" fill="currentColor" />
    <rect x="3" y="14" width="18" height="6" rx="2" fill="currentColor" />
    <circle cx="7" cy="7" r="1.1" fill="#222" />
    <circle cx="7" cy="17" r="1.1" fill="#222" />
  </svg>
);

/** The track's cover, or the logo when there is none or it fails to load. */
function Cover({ src }: { src: string | null }) {
  return (
    <ImageWithFallback
      className="vplayer-art"
      src={src}
      alt=""
      loading="eager"
      fallback={
        <span className="vplayer-blank">
          <Mark />
        </span>
      }
    />
  );
}

function SeekBar({ enabled, onSeek }: { enabled: boolean; onSeek: (sec: number) => void }) {
  const latest = useProgress();
  const position = latest.position;
  const length = enabled ? latest.length : 0;
  const [drag, setDrag] = useState<number | null>(null);
  const at = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  };
  const shown = drag ?? (length ? position / length : 0);
  const shownTime = `${clock(drag !== null ? drag * length : position)} / ${clock(length)}`;

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!length) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag(at(e));
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (drag === null) return;
    onSeek(at(e) * length);
    setDrag(null);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!length) return;
    if (e.key === "ArrowRight") onSeek(position + 5);
    else if (e.key === "ArrowLeft") onSeek(position - 5);
  };

  return (
    <div
      className={length ? "vplayer-progress seekable" : "vplayer-progress"}
      role="slider"
      aria-label={t("player.seek")}
      tabIndex={length ? 0 : -1}
      aria-valuemin={0}
      aria-valuemax={Math.round(length)}
      aria-valuenow={Math.round(position)}
      aria-valuetext={t("player.timeOf", { position: clock(position), length: clock(length) })}
      title={length ? shownTime : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={(e) => {
        if (drag !== null) setDrag(at(e));
      }}
      onPointerUp={onPointerUp}
      onPointerCancel={() => setDrag(null)}
      onKeyDown={onKeyDown}
    >
      <div style={{ width: `${Math.min(100, shown * 100)}%` }} />
      {length > 0 && <span className="vplayer-time">{shownTime}</span>}
    </div>
  );
}

export function PlayButton({ queue, index = 0, label }: { queue: PTrack[]; index?: number; label?: string }) {
  const now = useRequired(NowCtx);
  const actions = useRequired(ActionsCtx);
  const track = queue[index];
  if (!track) return null;
  const current = same(now.track, track);
  const active = current && now.playing;
  const click = () => (current && live(now.status) ? actions.toggle() : actions.play(queue, index));
  if (label)
    return (
      <Button kind="btn" onClick={click}>
        {active ? (
          <>
            <PauseIcon /> {t("player.pause")}
          </>
        ) : (
          <>
            <PlayIcon /> {label}
          </>
        )}
      </Button>
    );
  return (
    <Button
      kind={"play-btn" + (current ? " on" : "")}
      aria-label={active ? t("player.pause") : t("player.playTitle", { title: track.title })}
      onClick={click}
    >
      {active ? <PauseIcon /> : <PlayIcon />}
    </Button>
  );
}

type StationType = "library" | "recommended" | "mix" | "artist" | "tag";

export function StationButton({
  type,
  name,
  label,
  ghost,
}: {
  type: StationType;
  name?: string;
  label: string;
  ghost?: boolean;
}) {
  const now = useRequired(NowCtx);
  const actions = useRequired(ActionsCtx);
  const { me } = useAuth();
  const nav = useNavigate();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const path = `/station${qs({ type, name })}`;
  const on = now.station?.path === path;
  const active = on && now.playing;
  const click = () => {
    if (on && live(now.status)) return actions.toggle();
    if (!me && !name) return nav("/login");
    setBusy(true);
    setError("");
    actions
      .playStation(path)
      .catch((e) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <Button kind={ghost ? "btn ghost" : "btn"} type="button" loading={busy} onClick={click}>
        {active ? (
          <>
            <PauseIcon /> {t("player.pause")}
          </>
        ) : (
          <>
            <ScrobbleIcon /> {label}
          </>
        )}
      </Button>
      {error && (
        <span className="form-error station-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

export function StationRow({ type, label }: { type: "library" | "recommended" | "mix"; label: string }) {
  const now = useRequired(NowCtx);
  const actions = useRequired(ActionsCtx);
  const [error, setError] = useState("");
  const path = `/station${qs({ type })}`;
  const on = now.station?.path === path;
  const active = on && now.playing;
  const click = () => {
    if (on && live(now.status)) return actions.toggle();
    setError("");
    actions.playStation(path).catch((e) => setError(errorText(e)));
  };
  return (
    <li onClick={(e) => !(e.target as Element).closest("button") && click()}>
      <Button
        kind={"play-btn" + (on ? " on" : "")}
        type="button"
        aria-label={active ? t("player.pause") : label}
        onClick={click}
      >
        {active ? <PauseIcon /> : <PlayIcon />}
      </Button>
      <span>
        {label}
        {error && (
          <small className="form-error" role="alert">
            {" "}
            {error}
          </small>
        )}
      </span>
    </li>
  );
}

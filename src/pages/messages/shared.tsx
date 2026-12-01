import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Link } from "react-router-dom";
import { clearSentDraft } from "../../composer";
import { SendIcon, ChevLeftIcon, MoreIcon } from "../../icons";
import { locale, t } from "../../i18n";
import { Button } from "../../kit";
import { api, date, liveSend, mutate, userUrl } from "../../lib";
import { BARE_URL } from "../../md";
import { Avatar, useAction } from "../../ui/base";
import { updateUnreadCounts } from "../../unread";
import { UserLabels } from "../../ui/user-labels";
import { Username } from "../../ui/username";
import type { BlockResult } from "../../../shared/blocks";
import { DM_REACTIONS } from "../../../shared/dm";
import type { DmClientMessage, DmLink, DmLinkPreview, DmMessageContext, DmMute, DmUser } from "../../../shared/dm";
import { applyDmEvent, type Msg } from "../../dm";

export function useConversationMute(path: string, userId: number) {
  const action = useAction({ immediate: true });
  const setMuted = (muted: boolean) =>
    action.run(async () => {
      const reply = await api<DmMute>(`${path}/mute`, { body: { muted } });
      applyDmEvent(reply);
      updateUnreadCounts(userId, { dm: reply.counts });
    });
  return { ...action, setMuted };
}

const clock = (at: number) => new Date(at * 1000).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
const sameDay = (a: number, b: number) => new Date(a * 1000).toDateString() === new Date(b * 1000).toDateString();
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function dayLabel(at: number) {
  const now = Date.now() / 1000;
  if (sameDay(at, now)) return t("messages.today");
  if (sameDay(at, now - 86400)) return t("messages.yesterday");
  return date(at);
}

export const setBlocked = (username: string, block: boolean) =>
  api<BlockResult>("/block", { body: { username, block } });

const MAX_COMPOSER_HEIGHT = 160;

export function Composer({
  onSend,
  max,
  typing,
  placeholder,
}: {
  onSend: (body: string) => Promise<void>;
  max: number;
  typing?: DmClientMessage;
  placeholder: string;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const typed = useRef(0);
  const box = useRef<HTMLTextAreaElement>(null);

  const send = async () => {
    const draft = text;
    const body = draft.trim();
    if (!body || busy.current) return;
    busy.current = true;
    setSending(true);
    try {
      await onSend(body);
      setText((current) => clearSentDraft(current, draft));
      setError("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      busy.current = false;
      setSending(false);
      box.current?.focus();
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    send();
  };

  const key = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  const change = (value: string) => {
    setText(value);
    // Typing pings are throttled to one every two seconds.
    if (typing && Date.now() - typed.current > 2000) {
      typed.current = Date.now();
      liveSend(typing);
    }
  };

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    const h = el.scrollHeight + 2;
    el.style.height = Math.min(MAX_COMPOSER_HEIGHT, h) + "px";
    el.style.overflowY = h > MAX_COMPOSER_HEIGHT ? "auto" : "hidden";
  }, [text]);

  return (
    <form className="dm-composer" onSubmit={submit} aria-busy={sending}>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="dm-composer-row">
        <textarea
          ref={box}
          className="native-input"
          rows={1}
          value={text}
          maxLength={max}
          placeholder={placeholder}
          aria-label={t("messages.message")}
          name="message"
          autoFocus
          onKeyDown={key}
          onChange={(e) => change(e.target.value)}
        />
        <Button
          kind="btn"
          type="submit"
          aria-label={t("messages.send")}
          loading={sending}
          disabled={!text.trim() || sending}
        >
          <SendIcon />
        </Button>
      </div>
      {text.length > max - 200 && (
        <span className="muted small">{t("messages.charsLeft", { count: max - text.length })}</span>
      )}
    </form>
  );
}

export function Head({ user, back, children }: { user: DmUser; back: string; children?: ReactNode }) {
  return (
    <header className="dm-head">
      <Link to={back} className="dm-back" aria-label={t("messages.backToConversations")}>
        <ChevLeftIcon />
      </Link>
      <Link to={userUrl(user.username)} className="dm-who">
        <Avatar user={user} size={36} plain />
        <span>
          <b>
            <Username user={user} /> <UserLabels name={user.username} />
          </b>
          {user.realname && <span className="muted small">{user.realname}</span>}
        </span>
      </Link>
      {children}
    </header>
  );
}

export const moreButton = () =>
  ({
    label: t("messages.moreActions"),
    variant: "secondary",
    className: "more-btn",
    children: <MoreIcon />,
  }) as const;

type Paged<M> = { messages: M[]; more: boolean };

// Stick to the newest message, but hold the view still when earlier messages are prepended.
const nearBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 80;

export function useMessagePane<M extends Msg, T extends Paged<M>>(path: string, data: T | null, myId: number) {
  const scroller = useRef<HTMLDivElement>(null);
  const keep = useRef<number | null>(null);
  const pinned = useRef(true);
  const seenLast = useRef(0);
  const [older, setOlder] = useState(false);
  const [olderFailed, setOlderFailed] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const [context, setContext] = useState<(DmMessageContext<M> & { anchor: { id: number } }) | null>(null);
  const contextChanges = useRef(new Set<Map<number, Partial<Msg>>>());
  const anchor = context?.anchor;
  const target = anchor?.id ?? 0;
  const shown = context ?? data;
  const last = data?.messages.at(-1);
  const lastId = last?.id ?? 0;
  const firstId = shown?.messages[0]?.id ?? 0;

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (keep.current != null) {
      el.scrollTop = el.scrollHeight - keep.current;
      keep.current = null;
    } else if (!target) {
      const arrived = seenLast.current !== 0 && lastId !== seenLast.current;
      if (!arrived || pinned.current || last?.from === myId) {
        el.scrollTop = el.scrollHeight;
        setUnseen(false);
      } else {
        setUnseen(true);
      }
    }
    seenLast.current = lastId;
  }, [lastId, firstId, target]);

  useLayoutEffect(() => {
    if (!anchor) return;
    const frame = requestAnimationFrame(() => {
      const el = scroller.current;
      if (!el) return;
      const message = el.querySelector<HTMLElement>(`[data-message-id="${anchor.id}"]`);
      message?.focus({ preventScroll: true });
      message?.scrollIntoView?.({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [anchor]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    pinned.current = nearBottom(el);
    if (pinned.current) setUnseen(false);
  };

  const jumpToLatest = () => {
    if (context) {
      setContext(null);
      keep.current = null;
      seenLast.current = 0;
    }
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    setUnseen(false);
  };

  const loadOlder = async () => {
    if (older) return;
    setOlder(true);
    setOlderFailed(false);
    const changes = new Map<number, Partial<Msg>>();
    if (context) contextChanges.current.add(changes);
    try {
      const r = await api<T>(`${path}?before=${firstId}`);
      const el = scroller.current;
      if (context) {
        setContext((current) => {
          if (current?.anchor !== context.anchor || current.messages[0]?.id !== firstId) return current;
          if (el && r.messages.length) keep.current = el.scrollHeight - el.scrollTop;
          const earlier = r.messages.map((m) => ({ ...m, ...changes.get(m.id) }));
          return { ...current, messages: [...earlier, ...current.messages], more: r.more };
        });
        return;
      }
      if (el && r.messages.length) keep.current = el.scrollHeight - el.scrollTop;
      mutate<T>(path, (x) => {
        const earlier = r.messages.filter((m) => !x.messages.some((y) => y.id === m.id));
        return { ...x, messages: [...earlier, ...x.messages], more: r.more };
      });
    } catch {
      setOlderFailed(true);
    } finally {
      contextChanges.current.delete(changes);
      setOlder(false);
    }
  };

  const openContext = async (id: number, signal: AbortSignal) => {
    const changes = new Map<number, Partial<Msg>>();
    contextChanges.current.add(changes);
    try {
      const page = await api<DmMessageContext<M>>(`${path}/context/${id}`, { signal });
      if (signal.aborted) return;
      if (changes.get(id)?.deleted) throw new Error(t("messages.searchMessageUnavailable"));
      keep.current = null;
      setOlderFailed(false);
      const messages = page.messages.map((m) => ({ ...m, ...changes.get(m.id) }));
      setContext({ ...page, messages, anchor: { id } });
    } finally {
      contextChanges.current.delete(changes);
    }
  };

  const updateContext = (id: number, change: Partial<Msg>) => {
    for (const changes of contextChanges.current) {
      const previous = changes.get(id);
      if (!previous?.deleted) changes.set(id, { ...previous, ...change });
    }
    setContext((page) =>
      page?.messages.some((m) => m.id === id)
        ? { ...page, messages: page.messages.map((m) => (m.id === id ? { ...m, ...change } : m)) }
        : page
    );
  };

  return {
    scroller,
    older,
    olderFailed,
    loadOlder,
    lastId,
    unseen,
    onScroll,
    jumpToLatest,
    shown,
    target,
    openContext,
    updateContext,
  };
}

export function useTypingScroll(scroller: RefObject<HTMLDivElement | null>, count: number) {
  const previous = useRef(count);
  useLayoutEffect(() => {
    if (previous.current === count) return;
    previous.current = count;
    const el = scroller.current;
    if (el && nearBottom(el)) el.scrollTop = el.scrollHeight;
  }, [count, scroller]);
}

// Only mark read while the tab is actually visible.
export function useMarkRead(unread: number, lastId: number, mark: () => void) {
  useEffect(() => {
    if (!unread) return;
    const run = () => {
      if (document.visibilityState === "visible") mark();
    };
    run();
    document.addEventListener("visibilitychange", run);
    return () => document.removeEventListener("visibilitychange", run);
  }, [unread, lastId]);
}

function Reactions({
  m,
  myId,
  who,
  canReact,
  onReact,
}: {
  m: Msg;
  myId: number;
  who: (id: number) => string;
  canReact: boolean;
  onReact: (emoji: string) => void;
}) {
  if (!m.reactions.length) return null;
  return (
    <div className="dm-reactions">
      {m.reactions.map((r) => {
        const names = r.users.map(who).join(", ");
        return (
          <button
            type="button"
            key={r.emoji}
            className="dm-reaction"
            title={names}
            aria-label={`${r.emoji} ${names}`}
            aria-pressed={r.users.includes(myId)}
            disabled={!canReact}
            onClick={() => onReact(r.emoji)}
          >
            <span aria-hidden>{r.emoji}</span>
            {r.users.length > 1 && <span>{r.users.length}</span>}
          </button>
        );
      })}
    </div>
  );
}

const LINKS = new RegExp(`(${BARE_URL.source})`, "g");
const OUT = { target: "_blank", rel: "noopener noreferrer nofollow ugc" } as const;

function linked(parts: string[]) {
  return parts.map((s, i) =>
    i % 2 ? (
      <a key={i} href={s} {...OUT}>
        {s}
      </a>
    ) : (
      s
    )
  );
}

const previews = new Map<string, Promise<DmLinkPreview | null>>();
const PREVIEW_LIMIT = 128;

function previewOf(key: string): Promise<DmLinkPreview | null> {
  const cached = previews.get(key);
  if (cached) {
    previews.delete(key);
    previews.set(key, cached);
    return cached;
  }
  const req = api<DmLink>(`/dm/link?${key}`).then(
    (r) => r.preview,
    () => {
      if (previews.get(key) === req) previews.delete(key);
      return null;
    }
  );
  previews.set(key, req);
  if (previews.size > PREVIEW_LIMIT) {
    const oldest = previews.keys().next();
    if (!oldest.done) previews.delete(oldest.value);
  }
  return req;
}

function LinkCard({ where, url }: { where: string; url: string }) {
  const [p, setP] = useState<DmLinkPreview | null>(null);
  const [broken, setBroken] = useState(false);
  const card = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    let live = true;
    previewOf(`${where}&url=${encodeURIComponent(url)}`).then((v) => live && setP(v));
    return () => {
      live = false;
    };
  }, [where, url]);

  // arriving after the messages, so keep the newest in view if that's where the reader was
  useLayoutEffect(() => {
    const el = card.current;
    const pane = el?.closest(".dm-scroll");
    if (!el || !pane) return;
    if (pane.scrollHeight - pane.scrollTop - pane.clientHeight - el.offsetHeight < 120) {
      pane.scrollTop = pane.scrollHeight;
    }
  }, [p]);

  if (!p) return null;
  return (
    <a ref={card} className="dm-link" href={p.url} {...OUT}>
      {p.image && !broken && (
        <img src={`/api/dm/link/picture/${p.image}`} alt="" loading="lazy" onError={() => setBroken(true)} />
      )}
      <span className="dm-link-text">
        {p.site && <span className="dm-link-site">{p.site}</span>}
        <b>{p.title}</b>
        {p.description && <span className="dm-link-desc">{p.description}</span>}
      </span>
    </a>
  );
}

export const Bubble = memo(function Bubble({
  m,
  mine,
  myId,
  who,
  links,
  open,
  onToggle,
  unsendable,
  onUnsend,
  onReport,
  canReact,
  reactionPending = false,
  onReact,
}: {
  m: Msg;
  mine: boolean;
  myId: number;
  who: (id: number) => string;
  links: string | null;
  open: boolean;
  onToggle: (id: number) => void;
  unsendable: boolean;
  onUnsend: (id: number) => void;
  onReport: (id: number) => void;
  canReact: boolean;
  reactionPending?: boolean;
  onReact: (id: number, emoji: string) => void;
}) {
  const text = links && !m.deleted ? m.body : null;
  const parsed = useMemo(() => {
    if (text === null) return null;
    const parts = text.split(LINKS);
    return { body: linked(parts), url: parts[1] };
  }, [text]);
  if (m.deleted) return <div className="dm-bubble gone">{t("messages.messageDeleted")}</div>;
  let action = null;
  if (!mine)
    action = (
      <Button kind="link small" type="button" onClick={() => onReport(m.id)}>
        {t("messages.report")}
      </Button>
    );
  else if (unsendable)
    action = (
      <Button kind="link small" type="button" onClick={() => onUnsend(m.id)}>
        {t("messages.unsend")}
      </Button>
    );
  return (
    <>
      <div className="dm-bubble-row">
        <div className="dm-bubble" title={clock(m.at)}>
          {parsed?.body ?? m.body}
        </div>
        <Button
          kind="dm-actions-toggle"
          type="button"
          aria-label={t("messages.messageActions")}
          aria-expanded={open}
          onClick={() => onToggle(m.id)}
        >
          <MoreIcon />
        </Button>
      </div>
      {links && parsed?.url && <LinkCard where={links} url={parsed.url} />}
      <Reactions
        m={m}
        myId={myId}
        who={who}
        canReact={canReact && !reactionPending}
        onReact={(emoji) => onReact(m.id, emoji)}
      />
      {open && canReact && (
        <div className="dm-picker" role="group" aria-label={t("messages.react")}>
          {DM_REACTIONS.map((e) => {
            const on = m.reactions.some((r) => r.emoji === e && r.users.includes(myId));
            return (
              <button
                type="button"
                key={e}
                aria-pressed={on}
                disabled={reactionPending}
                onClick={() => onReact(m.id, e)}
              >
                {e}
              </button>
            );
          })}
        </div>
      )}
      {open && (
        <div className="dm-meta muted small">
          {clock(m.at)}
          {action && (
            <>
              <span className="dm-dot" aria-hidden>
                ·
              </span>
              {action}
            </>
          )}
        </div>
      )}
    </>
  );
});

export const DayDivider = ({ prev, at }: { prev: Msg | undefined; at: number }) =>
  !prev || !sameDay(prev.at, at) ? (
    <div className="dm-day">
      <span>{dayLabel(at)}</span>
    </div>
  ) : null;

export function JumpToLatest({ show, onJump, context }: { show: boolean; onJump: () => void; context?: boolean }) {
  if (!show) return null;
  return (
    <Button kind="btn small dm-jump" type="button" onClick={onJump}>
      {t(context ? "messages.backToLatest" : "messages.newMessagesBelow")}
    </Button>
  );
}

export function Older({
  more,
  older,
  failed = false,
  loadOlder,
}: {
  more: boolean;
  older: boolean;
  failed?: boolean;
  loadOlder: () => void;
}) {
  if (!more) return null;
  let label = t("messages.showEarlier");
  if (older) label = t("messages.loading");
  else if (failed) label = t("common.tryAgain");
  return (
    <div className="dm-older">
      {failed && !older && (
        <p className="form-error small" role="alert">
          {t("messages.earlierFailed")}
        </p>
      )}
      <Button kind="link small" type="button" onClick={loadOlder}>
        {label}
      </Button>
    </div>
  );
}

export function Blocked({ name, onUnblock }: { name: string; onUnblock: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const unblock = () => {
    setBusy(true);
    onUnblock().finally(() => setBusy(false));
  };
  return (
    <p className="dm-closed muted">
      {t("messages.blockedLine", { name })}{" "}
      <Button kind="link" type="button" loading={busy} onClick={unblock}>
        {t("messages.unblock")}
      </Button>
    </p>
  );
}

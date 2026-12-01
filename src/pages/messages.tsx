import { lazy, Suspense, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ChatIcon, PlusIcon } from "../icons";
import { t } from "../i18n";
import { Button } from "../kit";
import { ago, api, useApi, useAuth, useLive, useTitle } from "../lib";
import { Avatar, useAction } from "../ui/base";
import { UserLabels } from "../ui/user-labels";
import { Username } from "../ui/username";
import type { DmGroup } from "../../shared/dm";
import { type ListReply, type Thread, INBOX, REQUESTS, groupName } from "../dm";
import { GroupAvatar } from "./messages/avatar";

const Conversation = lazy(() => import("./messages/conversation").then((m) => ({ default: m.Conversation })));
const GroupConversation = lazy(() => import("./messages/group").then((m) => ({ default: m.GroupConversation })));
const Compose = lazy(() => import("./messages/compose").then((m) => ({ default: m.Compose })));
const NewConversation = lazy(() => import("./messages/new").then((m) => ({ default: m.NewConversation })));

type View = "inbox" | "requests" | "thread" | "new" | "group" | "compose";
type Row = { kind: "thread"; at: number; t: Thread } | { kind: "group"; at: number; g: DmGroup };

export function MessagesPage({ view }: { view: View }) {
  const p = useParams();
  const [sp] = useSearchParams();
  const { me } = useAuth();
  const requests = view === "requests" || (view === "thread" && sp.get("box") === "requests");
  const list = useApi<ListReply>(requests ? REQUESTS : INBOX);
  // pages past the first; the first stays live-updated, so anything it holds wins
  const [older, setOlder] = useState<{ box: string; reply: ListReply } | null>(null);
  const extra = older?.box === (requests ? REQUESTS : INBOX) ? older.reply : null;
  const more = useAction();
  const counts = me!.dm;
  const open = view !== "inbox" && view !== "requests";
  useTitle(counts.unread ? t("messages.titleUnread", { count: counts.unread }) : t("messages.title"));
  useLive((event) => {
    if (event.t !== "dm-mute") return;
    const { kind, id, muted } = event;
    const update = <T extends { id: number; muted: boolean }>(row: T): T => (row.id === id ? { ...row, muted } : row);
    setOlder((previous) => {
      if (!previous) return previous;
      const { reply } = previous;
      return {
        ...previous,
        reply:
          kind === "thread"
            ? { ...reply, items: reply.items.map(update) }
            : { ...reply, groups: reply.groups.map(update) },
      };
    });
  });

  let pane;
  if (view === "thread") {
    pane = <Conversation key={p.id} id={Number(p.id) || 0} back={requests ? "/messages/requests" : "/messages"} />;
  } else if (view === "new") {
    pane = <NewConversation key={p.name} name={p.name || ""} />;
  } else if (view === "group") {
    pane = <GroupConversation key={p.id} id={Number(p.id) || 0} />;
  } else if (view === "compose") {
    pane = <Compose />;
  } else {
    pane = (
      <div className="dm-blank muted">
        <ChatIcon />
        <p>{requests ? t("messages.chooseRequest") : t("messages.chooseConversation")}</p>
      </div>
    );
  }

  const items = list.data?.items;
  const groups = list.data?.groups;
  const live = useMemo(
    () => new Set([...(items ?? []).map((t) => `t${t.id}`), ...(groups ?? []).map((g) => `g${g.id}`)]),
    [items, groups]
  );
  const rows = useMemo(() => {
    const olderItems = (extra?.items ?? []).filter((t) => !live.has(`t${t.id}`));
    const olderGroups = (extra?.groups ?? []).filter((g) => !live.has(`g${g.id}`));
    const merged: Row[] = [
      ...(items ?? []).map((t): Row => ({ kind: "thread", at: t.at, t })),
      ...(groups ?? []).map((g): Row => ({ kind: "group", at: g.at, g })),
      ...olderItems.map((t): Row => ({ kind: "thread", at: t.at, t })),
      ...olderGroups.map((g): Row => ({ kind: "group", at: g.at, g })),
    ];
    return merged.sort((a, b) => b.at - a.at);
  }, [items, groups, extra, live]);
  const hasMore = (extra ?? list.data)?.more ?? false;
  const showOlder = () =>
    more.run(async () => {
      const box = requests ? REQUESTS : INBOX;
      const before = Math.min(...rows.map((r) => r.at));
      const page = await api<ListReply>(`${box}${box.includes("?") ? "&" : "?"}before=${before}`);
      setOlder({
        box,
        reply: {
          ...page,
          items: [...(extra?.items ?? []), ...page.items],
          groups: [...(extra?.groups ?? []), ...page.groups],
        },
      });
    });
  const currentId = Number(p.id);

  return (
    <div className="wrap page dm-page">
      <div className={`dm${open ? " dm-open" : ""}`}>
        <aside className="dm-side" aria-label={t("messages.conversations")}>
          <div className="dm-title-row">
            <h1 className="dm-title">{t("messages.title")}</h1>
            <Button
              kind="btn ghost small dm-new"
              href="/messages/new"
              aria-label={t("messages.newMessage")}
              title={t("messages.newMessage")}
            >
              <PlusIcon />
            </Button>
          </div>
          <nav className="tabs dm-tabs">
            <Link to="/messages" className={requests ? "" : "active"}>
              {t("messages.inbox")}
              {counts.unread > 0 && <b className="dot">{counts.unread}</b>}
            </Link>
            <Link to="/messages/requests" className={requests ? "active" : ""}>
              {t("messages.requests")}
              {counts.requests > 0 && <b className="dot">{counts.requests}</b>}
            </Link>
          </nav>
          {requests && <p className="muted small dm-hint">{t("messages.requestsHint")}</p>}
          {list.error ? (
            <p className="form-error">{list.error.message}</p>
          ) : (
            <ul className="dm-threads">
              {rows.map((r) =>
                r.kind === "thread" ? (
                  <ThreadRow
                    key={`t${r.t.id}`}
                    thread={r.t}
                    requests={requests}
                    current={view === "thread" && currentId === r.t.id}
                    myId={me!.id}
                  />
                ) : (
                  <GroupRow
                    key={`g${r.g.id}`}
                    g={r.g}
                    current={view === "group" && currentId === r.g.id}
                    myId={me!.id}
                  />
                )
              )}
              {list.data && !rows.length && (
                <li className="dm-none muted">{requests ? t("messages.noRequests") : t("messages.noConversations")}</li>
              )}
            </ul>
          )}
          {hasMore && (
            <Button kind="btn ghost small dm-older" loading={more.busy} onClick={showOlder}>
              {t("messages.showOlderConversations")}
            </Button>
          )}
          {more.note}
        </aside>
        <section className="dm-pane">
          <Suspense fallback={null}>{pane}</Suspense>
        </section>
      </div>
    </div>
  );
}

function ThreadRow({
  thread,
  requests,
  current,
  myId,
}: {
  thread: Thread;
  requests: boolean;
  current: boolean;
  myId: number;
}) {
  let preview = "";
  if (thread.last?.deleted) preview = t("messages.messageDeleted");
  else if (thread.last)
    preview = thread.last.from === myId ? t("messages.previewMine", { body: thread.last.body }) : thread.last.body;
  return (
    <li>
      <Link
        to={`/messages/${thread.id}${requests ? "?box=requests" : ""}`}
        className={`dm-thread${current ? " current" : ""}${thread.unread ? " unread" : ""}`}
      >
        <Avatar user={thread.user} size={44} plain />
        <span className="grow">
          <span className="dm-thread-top">
            <b>
              <Username user={thread.user} /> <UserLabels name={thread.user.username} />
            </b>
            <span className="muted small nowrap">
              {thread.muted && `${t("messages.muted")} · `}
              {ago(thread.at)}
            </span>
          </span>
          <span className="dm-preview">{preview}</span>
        </span>
        {thread.unread > 0 && (
          <b className="dot" aria-label={t("messages.unread", { count: thread.unread })}>
            {thread.unread}
          </b>
        )}
      </Link>
    </li>
  );
}

function GroupRow({ g, current, myId }: { g: DmGroup; current: boolean; myId: number }) {
  let preview = "";
  if (g.last?.event) preview = g.last.body;
  else if (g.last?.deleted) preview = t("messages.messageDeleted");
  else if (g.last?.from === myId) preview = t("messages.previewMine", { body: g.last.body });
  else if (g.last) preview = t("messages.preview", { name: g.last.name, body: g.last.body });
  return (
    <li>
      <Link to={`/messages/g/${g.id}`} className={`dm-thread${current ? " current" : ""}${g.unread ? " unread" : ""}`}>
        <GroupAvatar g={g} myId={myId} size={44} />
        <span className="grow">
          <span className="dm-thread-top">
            <b>{groupName(g, myId)}</b>
            <span className="muted small nowrap">
              {g.muted && `${t("messages.muted")} · `}
              {ago(g.at)}
            </span>
          </span>
          <span className="dm-preview">{preview}</span>
        </span>
        {g.unread > 0 && (
          <b className="dot" aria-label={t("messages.unread", { count: g.unread })}>
            {g.unread}
          </b>
        )}
      </Link>
    </li>
  );
}

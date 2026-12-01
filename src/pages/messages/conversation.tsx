import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Link, useNavigate } from "react-router-dom";
import { DropdownMenu, DropdownMenuItem } from "@astryxdesign/core/DropdownMenu";
import { t, tx } from "../../i18n";
import { Button } from "../../kit";
import { api, invalidate, invalidateAll, mutate, useApi, useAuth, useLive, userUrl } from "../../lib";
import { useAction } from "../../ui/base";
import { ReportButton } from "../../ui/shoutbox";
import { Username } from "../../ui/username";
import { updateUnreadCounts } from "../../unread";
import type { DmAccepted, DmCounts, DmDone, DmReacted, DmSent, DmUnsent, DmUser } from "../../../shared/dm";
import {
  type ListReply,
  type ThreadReply,
  INBOX,
  REQUESTS,
  applyDmEvent,
  place,
  refreshUnblockedUser,
  threadPath,
} from "../../dm";
import {
  Blocked,
  Bubble,
  Composer,
  DayDivider,
  Head,
  Older,
  moreButton,
  setBlocked,
  useConversationMute,
  useMarkRead,
  JumpToLatest,
  useMessagePane,
  useTypingScroll,
} from "./shared";
import { ConversationSearch } from "./search";

function DirectTyping({
  id,
  myId,
  other,
  scroller,
}: {
  id: number;
  myId: number;
  other: DmUser;
  scroller: RefObject<HTMLDivElement | null>;
}) {
  const [typing, setTyping] = useState(false);
  const typingTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useLive((e) => {
    if (e.t === "dm-typing" && e.threadId === id) {
      setTyping(true);
      clearTimeout(typingTimer.current);
      typingTimer.current = setTimeout(() => setTyping(false), 4000);
    }
    if (e.t === "dm" && e.thread.id === id && e.message.from !== myId) setTyping(false);
  });
  useEffect(() => () => clearTimeout(typingTimer.current), []);
  useTypingScroll(scroller, Number(typing));
  return typing ? (
    <p className="dm-typing muted small" role="status">
      {tx("messages.isTyping", { name: <Username user={other} /> })}
    </p>
  ) : null;
}

export function Conversation({ id, back }: { id: number; back: string }) {
  const q = useApi<ThreadReply>(threadPath(id));
  const { me } = useAuth();
  const nav = useNavigate();
  const [picked, setPicked] = useState(0);
  const [searching, setSearching] = useState(false);
  const [reporting, setReporting] = useState(0);
  const [blockedIncoming, setBlockedIncoming] = useState(false);
  const requestAction = useAction();
  const d = q.data;
  const thread = d?.thread;
  const myId = me!.id;
  const mute = useConversationMute(threadPath(id), myId);
  const username = thread?.user.username ?? "";
  const {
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
  } = useMessagePane(threadPath(id), d, myId);
  const counted = (r: { counts: DmCounts }) => updateUnreadCounts(myId, { dm: r.counts });
  const toggle = useCallback((id: number) => setPicked((picked) => (picked === id ? 0 : id)), []);
  const who = useCallback((uid: number) => (uid === myId ? t("messages.you") : username), [myId, username]);

  useLive((event) => {
    if (event.t === "dm-deleted" && event.threadId === id)
      updateContext(event.id, { body: "", deleted: true, reactions: [] });
    if (event.t === "dm-react" && event.threadId === id) updateContext(event.id, { reactions: event.reactions });
  });

  const unsend = useCallback(
    (messageId: number) =>
      api<DmUnsent>(`/dm/message/${messageId}`, { method: "DELETE" })
        .then(() => {
          applyDmEvent({ t: "dm-deleted", threadId: id, id: messageId });
          updateContext(messageId, { body: "", deleted: true, reactions: [] });
        })
        .catch(() => {}),
    [id]
  );

  const react = useCallback(
    (messageId: number, emoji: string) =>
      api<DmReacted>(`/dm/message/${messageId}/react`, { body: { emoji } })
        .then((r) => {
          applyDmEvent({ t: "dm-react", threadId: id, id: messageId, reactions: r.reactions });
          updateContext(messageId, { reactions: r.reactions });
        })
        .catch(() => {}),
    [id]
  );

  useMarkRead(thread?.unread ?? 0, lastId, () => {
    mutate<ThreadReply>(threadPath(id), (x) => ({ ...x, thread: { ...x.thread, unread: 0 } }));
    for (const path of [INBOX, REQUESTS]) {
      mutate<ListReply>(path, (x) => ({ ...x, items: x.items.map((i) => (i.id === id ? { ...i, unread: 0 } : i)) }));
    }
    api<DmDone>(`${threadPath(id)}/read`, { body: { upTo: lastId } })
      .then(counted)
      .catch(invalidateAll);
  });

  if (q.error) {
    return (
      <div className="dm-blank muted">
        <p>{q.error.message}</p>
        <Link to="/messages">{t("messages.backToMessages")}</Link>
      </div>
    );
  }
  if (!d || !thread || !shown) return null;
  const other = thread.user;

  const send = async (body: string) => {
    const r = await api<DmSent>("/dm/send", { body: { thread: id, body } });
    applyDmEvent({ t: "dm", ...r });
  };

  const leave = (r: DmDone) => {
    counted(r);
    place(null, id);
    nav(back, { replace: true });
  };

  const accept = async () => {
    const r = await api<DmAccepted>(`${threadPath(id)}/accept`, { body: {} });
    counted(r);
    place(r.thread);
    mutate<ThreadReply>(threadPath(id), (x) => ({ ...x, thread: r.thread }));
    nav(`/messages/${id}`, { replace: true });
  };

  const declineRequest = () => api<DmDone>(`${threadPath(id)}/decline`, { body: {} });
  const decline = () => declineRequest().then(leave);
  const remove = () => {
    if (!window.confirm(t("messages.confirmDeleteConversation", { name: other.username }))) return;
    return requestAction.run(() => api<DmDone>(threadPath(id), { method: "DELETE" }).then(leave));
  };

  const declineBlockedRequest = async () => {
    try {
      const r = await declineRequest();
      invalidateAll();
      leave(r);
    } catch {
      throw new Error(t("messages.blockedDeclineFailed", { name: other.username }));
    }
  };

  const block = async () => {
    try {
      await setBlocked(other.username, true);
    } catch {
      throw new Error(t("messages.blockFailed", { name: other.username }));
    }
    if (thread.incoming) {
      setBlockedIncoming(true);
      invalidate("/blocks");
      await declineBlockedRequest();
      return;
    }
    invalidateAll();
    nav(back, { replace: true });
  };

  const unblock = async () => {
    await setBlocked(other.username, false);
    refreshUnblockedUser(other.username, threadPath(id));
  };

  const canReact = thread.status === "active" && d.can && !d.blocked;

  // A report is filed against one message; staff see the ones around it.
  const lastTheirs = d.messages.findLast((m) => m.from !== me!.id && !m.deleted);
  const lastMine = d.messages.findLast((m) => m.from === me!.id && !m.deleted);

  let footer;
  if (thread.incoming) {
    footer = (
      <div className="dm-request">
        <p>
          <b>{tx("messages.wantsToMessage", { name: <Username user={other} /> })}</b>{" "}
          <span className="muted">{t("messages.wontKnow")}</span>
        </p>
        <div className="dm-request-actions">
          <Button
            kind="btn"
            type="button"
            disabled={requestAction.busy || blockedIncoming || d.blocked}
            onClick={() => requestAction.run(accept)}
          >
            {t("messages.accept")}
          </Button>
          <Button
            kind="btn ghost"
            type="button"
            disabled={requestAction.busy}
            onClick={() => requestAction.run(blockedIncoming || d.blocked ? declineBlockedRequest : decline)}
          >
            {t("messages.decline")}
          </Button>
          <Button
            kind="btn ghost"
            type="button"
            disabled={requestAction.busy || blockedIncoming || d.blocked}
            onClick={() => requestAction.run(block)}
          >
            {t("messages.block")}
          </Button>
        </div>
      </div>
    );
  } else if (d.blocked) {
    footer = <Blocked name={other.username} onUnblock={unblock} />;
  } else if (!d.can) {
    footer = <p className="dm-closed muted">{d.why}</p>;
  } else if (thread.left === 0) {
    footer = <p className="dm-closed muted">{tx("messages.requestSent", { name: <Username user={other} /> })}</p>;
  } else {
    const typingPing = thread.status === "active" ? { t: "typing" as const, thread: id } : undefined;
    footer = (
      <>
        {thread.left != null && (
          <p className="dm-closed muted small">
            {tx("messages.requestLeft", { name: <Username user={other} />, count: thread.left })}
          </p>
        )}
        <Composer
          key={other.id}
          onSend={send}
          max={d.max}
          typing={typingPing}
          placeholder={t("messages.messageTo", { name: other.username })}
        />
      </>
    );
  }

  return (
    <>
      <Head user={other} back={back}>
        <DropdownMenu placement="below" alignment="end" hasChevron={false} menuWidth={210} button={moreButton()}>
          <DropdownMenuItem
            label={t(thread.muted ? "messages.unmuteConversation" : "messages.muteConversation")}
            isDisabled={mute.busy}
            onClick={() => mute.setMuted(!thread.muted)}
          />
          <DropdownMenuItem label={t("messages.searchConversation")} onClick={() => setSearching(true)} />
          <DropdownMenuItem label={t("messages.viewProfile")} href={userUrl(other.username)} />
          {lastTheirs && (
            <DropdownMenuItem
              label={t("messages.reportUser", { name: other.username })}
              onClick={() => setReporting(lastTheirs.id)}
            />
          )}
          <DropdownMenuItem label={t("messages.deleteConversation")} onClick={remove} />
          {!blockedIncoming && (
            <DropdownMenuItem
              label={t(d.blocked ? "messages.unblockUser" : "messages.blockUser", { name: other.username })}
              onClick={() => requestAction.run(d.blocked ? unblock : block)}
            />
          )}
        </DropdownMenu>
      </Head>
      <div className="dm-scroll" ref={scroller} onScroll={onScroll}>
        <Older more={shown.more} older={older} failed={olderFailed} loadOlder={loadOlder} />
        {!shown.more && (
          <p className="dm-start muted small">{tx("messages.startWith", { name: <Username user={other} /> })}</p>
        )}
        <ol className="dm-msgs">
          {shown.messages.map((m, i) => {
            const prev = shown.messages[i - 1];
            const mine = m.from === me!.id;
            const joined = prev && prev.from === m.from && m.at - prev.at < 300;
            return (
              <li
                key={m.id}
                data-message-id={m.id}
                data-message-target={target === m.id || undefined}
                tabIndex={target === m.id ? -1 : undefined}
                className={`${mine ? "mine" : "theirs"}${joined ? " joined" : ""}`}
              >
                <DayDivider prev={prev} at={m.at} />
                <Bubble
                  m={m}
                  mine={mine}
                  myId={me!.id}
                  who={who}
                  links={thread.status === "active" ? `thread=${id}` : null}
                  open={picked === m.id}
                  onToggle={toggle}
                  unsendable={Date.now() / 1000 - m.at < d.unsendFor}
                  onUnsend={unsend}
                  onReport={setReporting}
                  canReact={canReact}
                  onReact={react}
                />
                {lastMine?.id === m.id && thread.status === "active" && thread.seen >= m.id && (
                  <div className="dm-meta muted small">{t("messages.seen")}</div>
                )}
              </li>
            );
          })}
        </ol>
        {!target && <DirectTyping id={id} myId={myId} other={other} scroller={scroller} />}
      </div>
      {requestAction.note}
      {mute.note}
      <JumpToLatest show={!!target || unseen} context={!!target} onJump={jumpToLatest} />
      {footer}
      {searching && (
        <ConversationSearch path={threadPath(id)} who={who} onJump={openContext} onClose={() => setSearching(false)} />
      )}
      {reporting > 0 && <ReportButton type="dm" id={reporting} open onClose={() => setReporting(0)} />}
    </>
  );
}

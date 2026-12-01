import { Activity, useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { Link, useNavigate } from "react-router-dom";
import { DropdownMenu, DropdownMenuItem } from "@astryxdesign/core/DropdownMenu";
import { ChevLeftIcon } from "../../icons";
import { t } from "../../i18n";
import { Button, Input, useConfirm } from "../../kit";
import { api, invalidateAll, mutate, useApi, useAuth, useLive, userUrl } from "../../lib";
import { updateUnreadCounts } from "../../unread";
import { Avatar, useAction } from "../../ui/base";
import { ReportButton } from "../../ui/shoutbox";
import { UserLabels } from "../../ui/user-labels";
import { Username } from "../../ui/username";
import type {
  DmDone,
  DmGroupCandidates,
  DmGroupMessage,
  DmGroupPage,
  DmGroupSent,
  DmReacted,
  DmUnsent,
  DmUser,
} from "../../../shared/dm";
import { type ListReply, INBOX, applyDmEvent, groupName, groupPath } from "../../dm";
import { GroupAvatar } from "./avatar";
import {
  Bubble,
  Composer,
  DayDivider,
  Older,
  moreButton,
  useConversationMute,
  useMarkRead,
  JumpToLatest,
  useMessagePane,
  useTypingScroll,
} from "./shared";
import { ConversationSearch } from "./search";

function typingLine(names: string[]) {
  if (names.length === 1) return t("messages.isTyping", { name: names[0] });
  if (names.length === 2) return t("messages.twoTyping", { a: names[0], b: names[1] });
  return t("messages.severalTyping");
}

function GroupTyping({ id, scroller }: { id: number; scroller: RefObject<HTMLDivElement | null> }) {
  const [typing, setTyping] = useState<string[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const stopTyping = (name: string) => {
    clearTimeout(timers.current.get(name));
    timers.current.delete(name);
    setTyping((names) => (names.includes(name) ? names.filter((n) => n !== name) : names));
  };

  useLive((e) => {
    if (e.t === "dm-group-typing" && e.groupId === id) {
      const name = e.name;
      clearTimeout(timers.current.get(name));
      timers.current.set(
        name,
        setTimeout(() => stopTyping(name), 4000)
      );
      setTyping((names) => (names.includes(name) ? names : [...names, name]));
    }
    if (e.t === "dm-group" && e.groupId === id) stopTyping(e.message.name);
  });

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);
  useTypingScroll(scroller, typing.length);
  return typing.length ? (
    <p className="dm-typing muted small" role="status">
      {typingLine(typing)}
    </p>
  ) : null;
}

export function GroupConversation({ id }: { id: number }) {
  const path = groupPath(id);
  const q = useApi<DmGroupPage>(path);
  const { me } = useAuth();
  const nav = useNavigate();
  const [info, setInfo] = useState(false);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState(0);
  const [reporting, setReporting] = useState(0);
  const [reactionState, setReactionState] = useState(new Map<number, "pending" | "failed">());
  const pendingReactions = useRef(new Set<number>());
  const d = q.data;
  const g = d?.group;
  const myId = me!.id;
  const mute = useConversationMute(path, myId);
  const members = g?.members;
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
  } = useMessagePane<DmGroupMessage, DmGroupPage>(path, d, myId);

  useLive((e) => {
    if (e.t === "dm-group-gone" && e.groupId === id) nav("/messages", { replace: true });
    if (e.t === "dm-group-deleted" && e.groupId === id) updateContext(e.id, { body: "", deleted: true, reactions: [] });
    if (e.t === "dm-group-react" && e.groupId === id) updateContext(e.id, { reactions: e.reactions });
  });

  const toggle = useCallback((id: number) => setPicked((picked) => (picked === id ? 0 : id)), []);
  const who = useCallback(
    (uid: number) => {
      if (uid === myId) return t("messages.you");
      return members?.find((u) => u.id === uid)?.username ?? t("messages.someoneWhoLeft");
    },
    [myId, members]
  );

  const unsend = useCallback(
    (messageId: number) =>
      api<DmUnsent>(`/dm/group/message/${messageId}`, { method: "DELETE" })
        .then(() => {
          applyDmEvent({ t: "dm-group-deleted", groupId: id, id: messageId });
          updateContext(messageId, { body: "", deleted: true, reactions: [] });
        })
        .catch(() => {}),
    [id]
  );

  const react = useCallback(
    async (messageId: number, emoji: string) => {
      if (pendingReactions.current.has(messageId)) return;
      pendingReactions.current.add(messageId);
      setReactionState((states) => new Map(states).set(messageId, "pending"));
      let failed = false;
      try {
        const r = await api<DmReacted>(`/dm/group/message/${messageId}/react`, { body: { emoji } });
        applyDmEvent({ t: "dm-group-react", groupId: id, id: messageId, reactions: r.reactions });
        updateContext(messageId, { reactions: r.reactions });
      } catch {
        failed = true;
      } finally {
        pendingReactions.current.delete(messageId);
        setReactionState((states) => {
          const next = new Map(states);
          if (failed) next.set(messageId, "failed");
          else next.delete(messageId);
          return next;
        });
      }
    },
    [id]
  );

  useMarkRead(g?.unread ?? 0, lastId, () => {
    mutate<DmGroupPage>(path, (x) => ({ ...x, group: { ...x.group, unread: 0 } }));
    mutate<ListReply>(INBOX, (x) => ({ ...x, groups: x.groups.map((i) => (i.id === id ? { ...i, unread: 0 } : i)) }));
    api<DmDone>(`${path}/read`, { body: { upTo: lastId } })
      .then((r) => updateUnreadCounts(me!.id, { dm: r.counts }))
      // the unread marks were cleared before asking; a failure puts them back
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
  if (!d || !g || !shown) return null;
  const name = groupName(g, myId);

  const send = async (body: string) => {
    const r = await api<DmGroupSent>(`${path}/send`, { body: { body } });
    applyDmEvent({ t: "dm-group", ...r });
  };

  return (
    <>
      <header className="dm-head">
        <Link to="/messages" className="dm-back" aria-label={t("messages.backToConversations")}>
          <ChevLeftIcon />
        </Link>
        <button type="button" className="dm-who dm-who-group" onClick={() => setInfo(!info)} aria-expanded={info}>
          <GroupAvatar g={g} myId={myId} size={36} />
          <span>
            <b>
              <Username name={name} />
            </b>
            <span className="muted small">{t("messages.people", { count: g.members.length })}</span>
          </span>
        </button>
        <DropdownMenu placement="below" alignment="end" hasChevron={false} menuWidth={210} button={moreButton()}>
          <DropdownMenuItem label={t("messages.searchConversation")} onClick={() => setSearching(true)} />
          <DropdownMenuItem
            label={t(g.muted ? "messages.unmuteConversation" : "messages.muteConversation")}
            isDisabled={mute.busy}
            onClick={() => mute.setMuted(!g.muted)}
          />
          <DropdownMenuItem
            label={info ? t("messages.backToMessages") : t("messages.groupDetails")}
            onClick={() => setInfo(!info)}
          />
        </DropdownMenu>
      </header>
      {mute.note}
      {info ? (
        <div className="dm-scroll" key="info">
          <GroupInfo key={d.group.id} d={d} onDone={() => setInfo(false)} />
        </div>
      ) : (
        <div className="dm-scroll" ref={scroller} onScroll={onScroll}>
          <Older more={shown.more} older={older} failed={olderFailed} loadOlder={loadOlder} />
          {!shown.more && (
            <p className="dm-start muted small">
              {g.title ? t("messages.startOfGroup", { title: g.title }) : t("messages.startOfThisGroup")}
            </p>
          )}
          <ol className="dm-msgs">
            {shown.messages.map((m, i) => {
              const prev = shown.messages[i - 1];
              if (m.event) {
                return (
                  <li key={m.id} className="dm-event">
                    <DayDivider prev={prev} at={m.at} />
                    <span className="muted small">{m.body}</span>
                  </li>
                );
              }
              const mine = m.from === myId;
              const joined = prev && !prev.event && prev.from === m.from && m.at - prev.at < 300;
              const reaction = reactionState.get(m.id);
              return (
                <li
                  key={m.id}
                  data-message-id={m.id}
                  data-message-target={target === m.id || undefined}
                  tabIndex={target === m.id ? -1 : undefined}
                  className={`${mine ? "mine" : "theirs"}${joined ? " joined" : ""}`}
                >
                  <DayDivider prev={prev} at={m.at} />
                  {!mine && !joined && (
                    <span className="dm-sender muted small">
                      {m.name} <UserLabels name={m.name} />
                    </span>
                  )}
                  <Bubble
                    m={m}
                    mine={mine}
                    myId={myId}
                    who={who}
                    links={`group=${id}`}
                    open={picked === m.id}
                    onToggle={toggle}
                    unsendable={Date.now() / 1000 - m.at < d.unsendFor}
                    onUnsend={unsend}
                    onReport={setReporting}
                    canReact={d.can}
                    reactionPending={reaction === "pending"}
                    onReact={react}
                  />
                  {!m.deleted && reaction === "pending" && (
                    <span className="muted small" role="status">
                      {t("messages.reactionPending")}
                    </span>
                  )}
                  {!m.deleted && reaction === "failed" && (
                    <span className="form-error" role="alert">
                      {t("messages.reactionFailed")}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
          {!target && <GroupTyping id={id} scroller={scroller} />}
        </div>
      )}
      {!info && <JumpToLatest show={!!target || unseen} context={!!target} onJump={jumpToLatest} />}
      {d.can ? (
        <Activity mode={info ? "hidden" : "visible"}>
          <Composer
            key={id}
            onSend={send}
            max={d.max}
            typing={{ t: "typing", group: id }}
            placeholder={t("messages.messageTo", { name })}
          />
        </Activity>
      ) : (
        !info && <p className="dm-closed muted">{d.why}</p>
      )}
      {searching && (
        <ConversationSearch
          path={path}
          who={who}
          onJump={async (messageId, signal) => {
            await openContext(messageId, signal);
            if (!signal.aborted) setInfo(false);
          }}
          onClose={() => setSearching(false)}
        />
      )}
      {reporting > 0 && <ReportButton type="group" id={reporting} open onClose={() => setReporting(0)} />}
    </>
  );
}

function GroupInfo({ d, onDone }: { d: DmGroupPage; onDone: () => void }) {
  const { me } = useAuth();
  const nav = useNavigate();
  const confirm = useConfirm();
  const act = useAction();
  const g = d.group;
  const path = groupPath(g.id);
  const owner = g.owner === me!.id;
  const [title, setTitle] = useState(g.title);
  const apply = (r: DmGroupSent) => applyDmEvent({ t: "dm-group", ...r });

  const rename = (e: FormEvent) => {
    e.preventDefault();
    act.run(async () => apply(await api<DmGroupSent>(`${path}/title`, { body: { title } })));
  };
  const makeOwner = (u: DmUser) =>
    confirm.ask({
      title: t("messages.changeOwner"),
      body: t("messages.changeOwnerBody", { name: u.username }),
      action: t("messages.makeOwner"),
      run: async () => apply(await api<DmGroupSent>(`${path}/owner`, { body: { user: u.id } })),
    });
  const remove = (u: DmUser) =>
    act.run(async () => {
      apply(await api<DmGroupSent>(`${path}/members/${u.id}`, { method: "DELETE" }));
    });
  const leave = () =>
    confirm.ask({
      title: t("messages.leaveGroup"),
      body: owner && g.members.length > 1 ? t("messages.leaveBodyOwner") : t("messages.leaveBody"),
      action: t("messages.leave"),
      danger: true,
      run: async () => {
        const r = await api<DmDone>(`${path}/leave`, { body: {} });
        updateUnreadCounts(me!.id, { dm: r.counts });
        applyDmEvent({ t: "dm-group-gone", groupId: g.id });
        nav("/messages", { replace: true });
      },
    });

  return (
    <div className="dm-info">
      <div className="dm-info-head">
        <h2>{t("messages.groupDetails")}</h2>
        <Button kind="link small" type="button" onClick={onDone}>
          {t("messages.done")}
        </Button>
      </div>
      {owner && (
        <form className="dm-info-title" onSubmit={rename}>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("messages.groupName")}
            aria-label={t("messages.groupName")}
          />
          <Button kind="btn small" disabled={title.trim() === g.title}>
            {t("messages.save")}
          </Button>
        </form>
      )}
      <h3>{t("messages.membersOf", { count: g.members.length, size: d.size })}</h3>
      <ul className="dm-members">
        {g.members.map((u) => (
          <li key={u.id}>
            <Avatar user={u} size={32} />
            <Link to={userUrl(u.username)} className="grow">
              <Username user={u} /> <UserLabels name={u.username} />
              {u.id === me!.id && <span className="muted"> {t("messages.youSuffix")}</span>}
            </Link>
            {u.id === g.owner && <span className="badge off">{t("messages.owner")}</span>}
            {owner && u.id !== me!.id && (
              <span className="dm-member-actions">
                <Button kind="link small" type="button" onClick={() => makeOwner(u)}>
                  {t("messages.makeOwner")}
                </Button>
                <Button kind="link small" type="button" onClick={() => remove(u)}>
                  {t("messages.remove")}
                </Button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {owner && g.members.length < d.size && <AddPeople groupId={g.id} onAdd={apply} />}
      {act.note}
      <Button kind="btn ghost" type="button" onClick={leave}>
        {t("messages.leaveGroup")}
      </Button>
      {confirm.dialog}
    </div>
  );
}

function AddPeople({ groupId, onAdd }: { groupId: number; onAdd: (r: DmGroupSent) => void }) {
  const q = useApi<DmGroupCandidates>(`/dm/group/candidates?group=${groupId}`);
  const act = useAction();
  const add = (u: DmUser) =>
    act.run(async () => {
      onAdd(await api<DmGroupSent>(`${groupPath(groupId)}/members`, { body: { user: u.id } }));
      q.reload();
    });
  const users = q.data?.users ?? [];
  return (
    <>
      <h3>{t("messages.addPeople")}</h3>
      {q.data && !users.length && <p className="muted small">{t("messages.addPeopleNone")}</p>}
      <ul className="dm-members">
        {users.map((u) => (
          <li key={u.id}>
            <Avatar user={u} size={32} plain />
            <span className="grow">
              <Username user={u} /> <UserLabels name={u.username} />
            </span>
            <Button kind="link small" type="button" onClick={() => add(u)}>
              {t("messages.add")}
            </Button>
          </li>
        ))}
      </ul>
      {act.note}
    </>
  );
}

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { DropdownMenu, DropdownMenuItem } from "@astryxdesign/core/DropdownMenu";
import { Ico } from "../../icons";
import { t } from "../../i18n";
import { Button, Input, useConfirm } from "../../kit";
import { api, invalidateAll, mutate, useApi, useAuth, useLive, userUrl } from "../../lib";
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
import { type ListReply, type Msg, INBOX, applyDmEvent, groupName, groupPath } from "../../dm";
import { GroupAvatar } from "./avatar";
import { Bubble, Composer, DayDivider, Older, moreButton, useMarkRead, useMessagePane } from "./shared";

function typingLine(names: string[]) {
  if (names.length === 1) return t("messages.isTyping", { name: names[0] });
  if (names.length === 2) return t("messages.twoTyping", { a: names[0], b: names[1] });
  return t("messages.severalTyping");
}

export function GroupConversation({ id }: { id: number }) {
  const path = groupPath(id);
  const q = useApi<DmGroupPage>(path);
  const { me, setMe } = useAuth();
  const nav = useNavigate();
  const [typing, setTyping] = useState<string[]>([]);
  const [info, setInfo] = useState(false);
  const [picked, setPicked] = useState(0);
  const [reporting, setReporting] = useState(0);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const d = q.data;
  const g = d?.group;
  const { scroller, older, loadOlder, lastId } = useMessagePane<DmGroupMessage, DmGroupPage>(path, d, typing.length);

  const stopTyping = (name: string) => {
    clearTimeout(timers.current.get(name));
    timers.current.delete(name);
    setTyping((names) => names.filter((n) => n !== name));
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
    if (e.t === "dm-group" && e.group.id === id) stopTyping(e.message.name);
    if (e.t === "dm-group-gone" && e.groupId === id) nav("/messages", { replace: true });
  });

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);

  useMarkRead(g?.unread ?? 0, lastId, () => {
    mutate<DmGroupPage>(path, (x) => ({ ...x, group: { ...x.group, unread: 0 } }));
    mutate<ListReply>(INBOX, (x) => ({ ...x, groups: x.groups.map((i) => (i.id === id ? { ...i, unread: 0 } : i)) }));
    api<DmDone>(`${path}/read`, { body: { upTo: lastId } })
      .then((r) => setMe({ ...me!, dm: r.counts }))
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
  if (!d || !g) return null;
  const myId = me!.id;
  const name = groupName(g, myId);

  const send = async (body: string) => {
    const r = await api<DmGroupSent>(`${path}/send`, { body: { body } });
    applyDmEvent({ t: "dm-group", ...r });
  };

  const unsend = (m: Msg) =>
    api<DmUnsent>(`/dm/group/message/${m.id}`, { method: "DELETE" })
      .then(() => applyDmEvent({ t: "dm-group-deleted", groupId: id, id: m.id }))
      .catch(() => {});

  const react = (m: Msg, emoji: string) =>
    api<DmReacted>(`/dm/group/message/${m.id}/react`, { body: { emoji } })
      .then((r) => applyDmEvent({ t: "dm-group-react", groupId: id, id: m.id, reactions: r.reactions }))
      .catch(() => {});

  const who = (uid: number) => {
    if (uid === myId) return t("messages.you");
    return g.members.find((u) => u.id === uid)?.username ?? t("messages.someoneWhoLeft");
  };

  return (
    <>
      <header className="dm-head">
        <Link to="/messages" className="dm-back" aria-label={t("messages.backToConversations")}>
          <Ico.ChevLeft />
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
          <DropdownMenuItem
            label={info ? t("messages.backToMessages") : t("messages.groupDetails")}
            onClick={() => setInfo(!info)}
          />
        </DropdownMenu>
      </header>
      {info ? (
        <div className="dm-scroll" key="info">
          <GroupInfo key={d.group.id} d={d} onDone={() => setInfo(false)} />
        </div>
      ) : (
        <div className="dm-scroll" ref={scroller}>
          <Older more={d.more} older={older} loadOlder={loadOlder} />
          {!d.more && (
            <p className="dm-start muted small">
              {g.title ? t("messages.startOfGroup", { title: g.title }) : t("messages.startOfThisGroup")}
            </p>
          )}
          <ol className="dm-msgs">
            {d.messages.map((m, i) => {
              const prev = d.messages[i - 1];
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
              return (
                <li key={m.id} className={`${mine ? "mine" : "theirs"}${joined ? " joined" : ""}`}>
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
                    onToggle={() => setPicked(picked === m.id ? 0 : m.id)}
                    unsendable={Date.now() / 1000 - m.at < d.unsendFor}
                    onUnsend={() => unsend(m)}
                    onReport={() => setReporting(m.id)}
                    canReact={d.can}
                    onReact={(e) => react(m, e)}
                  />
                </li>
              );
            })}
          </ol>
          {typing.length > 0 && (
            <p className="dm-typing muted small" role="status">
              {typingLine(typing)}
            </p>
          )}
        </div>
      )}
      {!info &&
        (d.can ? (
          <Composer
            key={id}
            onSend={send}
            max={d.max}
            typing={{ t: "typing", group: id }}
            placeholder={t("messages.messageTo", { name })}
          />
        ) : (
          <p className="dm-closed muted">{d.why}</p>
        ))}
      {reporting > 0 && <ReportButton type="group" id={reporting} open onClose={() => setReporting(0)} />}
    </>
  );
}

function GroupInfo({ d, onDone }: { d: DmGroupPage; onDone: () => void }) {
  const { me, setMe } = useAuth();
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
        setMe({ ...me!, dm: r.counts });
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

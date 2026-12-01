import { Suspense, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { CloseIcon, ChevLeftIcon } from "../../icons";
import { t } from "../../i18n";
import { Button, Input } from "../../kit";
import { api, qs, useApi, useAuth } from "../../lib";
import { Avatar, useAction } from "../../ui/base";
import { UserLabels } from "../../ui/user-labels";
import { Username } from "../../ui/username";
import type { DmGroupCandidates, DmGroupSent, DmUser } from "../../../shared/dm";
import type { SearchResults } from "../../../shared/search";
import { placeGroup } from "../../dm";

function PersonRow({ user, onPick }: { user: DmUser; onPick: (u: DmUser) => void }) {
  return (
    <li>
      <button type="button" className="dm-suggest" onClick={() => onPick(user)}>
        <Avatar user={user} size={32} plain />
        <span className="grow">
          <Username user={user} /> <UserLabels name={user.username} />
        </span>
      </button>
    </li>
  );
}

function SearchingPeople() {
  return (
    <li className="muted small">
      <span role="status">{t("messages.loading")}</span>
    </li>
  );
}

function FoundPeople({
  term,
  skip,
  hasLocal,
  onPick,
}: {
  term: string;
  skip: Set<number>;
  hasLocal: boolean;
  onPick: (u: DmUser) => void;
}) {
  const q = useApi<SearchResults>(`/search${qs({ q: term, type: "users" })}`);
  if (q.error) {
    return (
      <li className="muted small">
        <span role="alert">{t("common.requestFailed")}</span>
      </li>
    );
  }
  if (q.loading) return <SearchingPeople />;
  const users = (q.data?.users ?? []).filter((u) => !skip.has(u.id));
  if (!hasLocal && !users.length) {
    return (
      <li className="muted small">
        <span role="status">{t("messages.noMatch", { query: term })}</span>
      </li>
    );
  }
  return users.map((u) => <PersonRow key={u.id} user={u} onPick={onPick} />);
}

export function Compose() {
  const q = useApi<DmGroupCandidates>("/dm/group/candidates");
  const { me } = useAuth();
  const nav = useNavigate();
  const act = useAction();
  const [picked, setPicked] = useState<DmUser[]>([]);
  const [find, setFind] = useState("");
  const [term, setTerm] = useState("");
  const [naming, setNaming] = useState(false);
  const [title, setTitle] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setTerm(find.trim()), 250);
    return () => clearTimeout(timer);
  }, [find]);
  if (q.error) {
    return (
      <div className="dm-blank muted">
        <p>{q.error.message}</p>
        <Link to="/messages">{t("messages.backToMessages")}</Link>
      </div>
    );
  }
  const d = q.data;
  if (!d) return null;

  const contacts = new Set(d.users.map((u) => u.id));
  const stranger = picked.find((u) => !contacts.has(u.id));
  const full = picked.length >= d.size - 1;
  const skip = new Set([me!.id, ...picked.map((u) => u.id)]);
  const query = find.trim();
  const searchAll = !!query && !picked.length;
  const needle = query.toLowerCase();
  const local = d.users.filter(
    (u) =>
      !skip.has(u.id) &&
      (!needle || u.username.toLowerCase().includes(needle) || u.realname.toLowerCase().includes(needle))
  );

  const pick = (u: DmUser) => {
    setPicked((list) => [...list, u]);
    setFind("");
    setTerm("");
  };
  const drop = (id: number) => setPicked((list) => list.filter((u) => u.id !== id));
  const next = () => {
    if (picked.length === 1) nav(`/messages/to/${encodeURIComponent(picked[0].username)}`);
    else setNaming(true);
  };
  const create = (e: FormEvent) => {
    e.preventDefault();
    act.run(async () => {
      const r = await api<DmGroupSent>("/dm/group", { body: { title, users: picked.map((u) => u.id) } });
      placeGroup(r.group);
      nav(`/messages/g/${r.group.id}`, { replace: true });
    });
  };

  const tags = (removable: boolean) => (
    <ul className="dm-tags">
      {picked.map((u) => (
        <li key={u.id}>
          <Avatar user={u} size={20} plain />
          {u.username}
          {removable && (
            <button
              type="button"
              aria-label={t("messages.removeUser", { name: u.username })}
              onClick={() => drop(u.id)}
            >
              <CloseIcon />
            </button>
          )}
        </li>
      ))}
    </ul>
  );

  if (naming) {
    return (
      <>
        <header className="dm-head">
          <button
            type="button"
            className="dm-back dm-back-step"
            aria-label={t("messages.backToPeople")}
            onClick={() => setNaming(false)}
          >
            <ChevLeftIcon />
          </button>
          <span className="dm-who">
            <b>{t("messages.newGroup")}</b>
          </span>
        </header>
        <form className="dm-scroll dm-info" onSubmit={create}>
          {tags(false)}
          <Input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("messages.groupNameOptional")}
            aria-label={t("messages.groupName")}
          />
          <p className="muted small">{t("messages.ownerNote")}</p>
          {act.note}
          <Button kind="btn" loading={act.busy}>
            {t("messages.startGroup")}
          </Button>
        </form>
      </>
    );
  }

  let hint = "";
  if (stranger) hint = t("messages.strangerNoGroup", { name: stranger.username });
  else if (full) hint = t("messages.groupFull", { count: d.size });
  else if (picked.length === 1) hint = t("messages.addMoreForGroup");

  return (
    <>
      <header className="dm-head">
        <Link to="/messages" className="dm-back" aria-label={t("messages.backToConversations")}>
          <ChevLeftIcon />
        </Link>
        <span className="dm-who">
          <b>{t("messages.newMessage")}</b>
        </span>
        <Button kind="btn ghost small" type="button" disabled={!picked.length} onClick={next}>
          {t("messages.next")}
        </Button>
      </header>
      <div className="dm-scroll dm-info">
        {!stranger && !full && (
          <Input
            type="search"
            autoFocus
            value={find}
            onChange={(e) => setFind(e.target.value)}
            placeholder={t("messages.searchPeople")}
            aria-label={t("messages.to")}
          />
        )}
        {picked.length > 0 && tags(true)}
        {hint && <p className="muted small">{hint}</p>}
        {!stranger && !full && (
          <ul className="dm-members">
            {local.map((u) => (
              <PersonRow key={u.id} user={u} onPick={pick} />
            ))}
            {searchAll && query !== term && <SearchingPeople />}
            {searchAll && query === term && (
              <Suspense key={term} fallback={<SearchingPeople />}>
                <FoundPeople
                  term={term}
                  skip={new Set([...skip, ...local.map((u) => u.id)])}
                  hasLocal={local.length > 0}
                  onPick={pick}
                />
              </Suspense>
            )}
          </ul>
        )}
        {picked.length > 0 && needle && !local.length && (
          <p className="muted small">{t("messages.noMatch", { query })}</p>
        )}
      </div>
    </>
  );
}

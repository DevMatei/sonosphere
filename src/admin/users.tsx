import { useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { StaffUserLink, StaffUserList } from "../../shared/admin";
import { SpotifyIcon, DiscordIcon, LastfmIcon, SortUpIcon, SortDownIcon } from "../icons";
import { SearchField, Select } from "../kit";
import { ago, date, dateTime, num, qs, useApi, useTitle } from "../lib";
import { Async, Avatar, Empty, Pager } from "../ui/base";
import { Username } from "../ui/username";
import {
  RED,
  SCROLL,
  SEARCH,
  TABLE,
  TOOLBAR,
  WHO,
  StatusBadges,
  adminUrl,
  sortButton,
  useQuery,
  usePermission,
} from "./common";
import { t } from "./i18n";

const USER_FILTERS = [
  ["all", "admin.filterEveryone"],
  ["reported", "admin.filterReported"],
  ["suspended", "admin.suspended"],
  ["banned", "admin.banned"],
  ["unconfirmed", "admin.filterUnconfirmed"],
  ["probation", "admin.filterProbation"],
  ["staff", "admin.filterStaff"],
  ["admins", "admin.filterAdmins"],
  ["moderators", "admin.filterModerators"],
] as const;

const defaultDir = (key: string) => (key === "username" ? "asc" : "desc");

const LINKS: Record<StaffUserLink, () => [ReactNode, string]> = {
  spotify: () => [<SpotifyIcon />, t("admin.linkedTo", { name: "Spotify" })],
  discord: () => [<DiscordIcon />, t("admin.linkedTo", { name: "Discord" })],
  lastfm: () => [<LastfmIcon />, t("admin.importedFrom", { name: "Last.fm" })],
};

function UserLinks({ links }: { links: StaffUserLink[] }) {
  if (!links.length) return null;
  return (
    <span className="inline-flex gap-1 ms-1.5 align-middle text-[13px] text-site-muted">
      {links.map((l) => {
        const [icon, label] = LINKS[l]();
        return (
          <span key={l} title={label} aria-label={label} role="img" className="inline-flex">
            {icon}
          </span>
        );
      })}
    </span>
  );
}

export function Users() {
  const [sp, set] = useQuery();
  const can = usePermission();
  const term = sp.get("q") || "";
  const filter = sp.get("filter") || "all";
  const sort = sp.get("sort") || "registered";
  const dir = sp.get("dir") || defaultDir(sort);
  const page = sp.get("page") || "";
  const [text, setText] = useState(term);
  const q = useApi<StaffUserList>(
    `/admin/users${qs({ q: term, filter: filter === "all" ? "" : filter, sort, dir, page })}`
  );
  useTitle(t("admin.navUsers"));
  const search = (e: FormEvent) => {
    e.preventDefault();
    set({ q: text.trim() });
  };
  const sortBy = (key: string) => {
    if (sort !== key) set({ sort: key, dir: defaultDir(key) });
    else set({ sort: key, dir: dir === "asc" ? "desc" : "asc" });
  };
  const th = (key: string, label: string, cls = "") => {
    const on = sort === key;
    let ariaSort: "ascending" | "descending" | "none" = "none";
    if (on) ariaSort = dir === "asc" ? "ascending" : "descending";
    return (
      <th className={cls} aria-sort={ariaSort}>
        <button type="button" className={sortButton(on)} onClick={() => sortBy(key)}>
          {label}
          {on && (dir === "asc" ? <SortUpIcon /> : <SortDownIcon />)}
        </button>
      </th>
    );
  };
  return (
    <>
      <div className={TOOLBAR}>
        <form className={`${SEARCH} max-[860px]:flex-[1_1_100%]`} onSubmit={search}>
          <SearchField
            value={text}
            onChange={setText}
            placeholder={can("users.private.read") ? t("admin.searchUsersAdmin") : t("admin.searchUsersModerator")}
            label={t("admin.searchUsers")}
            clearable
          />
        </form>
        <Select
          label={t("admin.show")}
          value={filter}
          onChange={(v) => set({ filter: v === "all" ? "" : v })}
          options={USER_FILTERS.map(([k, l]): [string, string] => [k, t(l)])}
        />
      </div>
      <Async q={q}>
        {(d) => (
          <>
            <p className="muted small">
              {term
                ? t("admin.accountsMatching", { count: d.total, term })
                : t("admin.accountCount", { count: d.total })}
            </p>
            {d.items.length === 0 ? (
              <Empty>{t("admin.noAccountsMatch")}</Empty>
            ) : (
              <div className={SCROLL}>
                <table className={TABLE}>
                  <thead>
                    <tr>
                      {th("username", t("admin.account"))}
                      <th>{t("admin.status")}</th>
                      {th("scrobbles", t("admin.colScrobbles"), "num")}
                      {th("reports", t("admin.openReportsLabel"), "num")}
                      {th("registered", t("admin.joined"))}
                      {th("login", t("admin.lastLogin"))}
                    </tr>
                  </thead>
                  <tbody>
                    {d.items.map((u) => (
                      <tr key={u.id}>
                        <td>
                          <div className={WHO}>
                            <Avatar user={u} size={28} />
                            <span>
                              <Link className="strong" to={adminUrl(u.username)}>
                                <Username user={u} />
                              </Link>
                              <UserLinks links={u.links} />
                              {(u.realname || u.email) && (
                                <span className="muted small">
                                  {" "}
                                  {[u.realname, u.email].filter(Boolean).join(" · ")}
                                </span>
                              )}
                            </span>
                          </div>
                        </td>
                        <td>
                          <StatusBadges u={u} />
                        </td>
                        <td className="num">{num(u.scrobbles)}</td>
                        <td className="num">
                          {u.openReports ? <b className={RED}>{u.openReports}</b> : <span className="muted">0</span>}
                        </td>
                        <td className="nowrap" title={dateTime(u.registeredAt)}>
                          {date(u.registeredAt)}
                        </td>
                        <td className="nowrap muted">{u.lastLogin ? ago(u.lastLogin) : "–"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <Pager total={d.total} limit={d.limit} />
          </>
        )}
      </Async>
    </>
  );
}

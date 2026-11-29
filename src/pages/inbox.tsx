import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { ago, api, qs, useApi, useAuth, useTitle } from "../lib";
import type { Notifications, NotificationsRead } from "../../shared/notifications";
import { Async, Avatar, Empty, Pager } from "../ui/base";
import { NoticeText } from "../ui/notice";
import { t } from "../i18n";

export function Inbox() {
  const [sp] = useSearchParams();
  const page = Number(sp.get("page")) || 1;
  const q = useApi<Notifications>(`/notifications${qs({ page })}`);
  const { me, refresh } = useAuth();
  useTitle(t("messages.inbox"));

  useEffect(() => {
    const unread = q.data?.items.filter((n) => !n.read).map((n) => n.id) ?? [];
    if (unread.length) api<NotificationsRead>("/notifications/read", { body: { ids: unread } }).then(refresh);
  }, [q.data]);

  return (
    <div className="wrap page narrow">
      <h1 className="page-title">{t("messages.inbox")}</h1>
      <Async q={q}>
        {(d) =>
          d.items.length ? (
            <>
              <ul className="feed">
                {d.items.map((n) => (
                  <li key={n.id} className={n.read ? "" : "unread"}>
                    {n.actor.username ? (
                      <Avatar user={{ username: n.actor.username, image: n.actor.image }} />
                    ) : (
                      <span className="avatar" />
                    )}
                    <div className="grow">
                      <NoticeText n={n} me={me!.username} />
                    </div>
                    <span className="muted small nowrap">{ago(n.createdAt)}</span>
                  </li>
                ))}
              </ul>
              <Pager total={d.total} limit={d.limit} />
            </>
          ) : (
            <Empty>{t("messages.inboxEmpty")}</Empty>
          )
        }
      </Async>
    </div>
  );
}

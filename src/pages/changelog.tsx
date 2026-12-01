import { useState } from "react";
import type { Changelog as ChangelogData, ChangelogPost } from "../../shared/changelog";
import { t } from "../i18n";
import { Button } from "../kit";
import { api, qs, TITLES, useApi, useAuth, useParam, useTitle } from "../lib";
import { Async, Empty, Pager, useAction } from "../ui/base";
import { ChangelogArticle } from "../ui/changelog-post";

export function Changelog() {
  useTitle(TITLES.changelog);
  const [page] = useParam("page", "1");
  const q = useApi<ChangelogData>(`/changelog${qs({ page })}`);
  const admin = useAuth().me?.role === "admin";

  return (
    <div className="wrap page">
      <div className="mx-auto max-w-[68ch]">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <h1 className="page-title mb-0">{t("dev.changelogHeading")}</h1>
          {admin && (
            <div className="row">
              <Button kind="btn ghost" href="/admin/changelog">
                {t("dev.changelogManage")}
              </Button>
              <Button kind="btn" href="/admin/changelog/new">
                {t("dev.changelogNew")}
              </Button>
            </div>
          )}
        </div>
        {q.error ? (
          <div role="alert">
            <p>{q.error.message}</p>
            <Button kind="btn ghost" onClick={q.reload}>
              {t("common.tryAgain")}
            </Button>
          </div>
        ) : (
          <Async q={q}>
            {(data) => (
              <>
                {data.items.length ? (
                  <div className="border-t border-site-line">
                    {data.items.map((post) => (
                      <Post key={post.id} post={post} admin={admin} />
                    ))}
                  </div>
                ) : (
                  <Empty>{t("dev.changelogEmpty")}</Empty>
                )}
                <Pager total={data.total} limit={data.limit} />
              </>
            )}
          </Async>
        )}
      </div>
    </div>
  );
}

function Post({ post, admin }: { post: ChangelogData["items"][number]; admin: boolean }) {
  const [full, setFull] = useState<ChangelogPost | null>(null);
  const read = useAction();
  return (
    <ChangelogArticle
      post={full ?? post}
      actions={
        admin && (
          <Button kind="btn ghost small" href={`/admin/changelog/${post.id}/edit`}>
            {t("dev.changelogEdit")}
          </Button>
        )
      }
      afterBody={
        post.truncated &&
        !full && (
          <>
            <Button
              kind="btn ghost small"
              loading={read.busy}
              onClick={() => read.run(async () => setFull(await api<ChangelogPost>(`/changelog/${post.id}`)))}
            >
              {t("music.readMore")}
            </Button>
            {read.note}
          </>
        )
      }
    />
  );
}

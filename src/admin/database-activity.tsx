import type { DatabaseActivity as Activity } from "../../shared/admin";
import { Button } from "../kit";
import { api, num, useApi, useTitle } from "../lib";
import { Async, Empty, Section } from "../ui/base";
import { t } from "./i18n";
import { useFlash } from "./common";

export function DatabaseActivity() {
  const q = useApi<Activity[]>("/admin/database-activity");
  const restart = useFlash();
  const title = t("admin.databaseActivity");
  useTitle(title);
  return (
    <Section title={title}>
      <p>{t("admin.databaseActivityHint")}</p>
      <Button kind="btn ghost" onClick={q.reload}>
        {t("admin.databaseRefresh")}
      </Button>
      <Button
        kind="btn danger"
        onClick={() => {
          if (!window.confirm(t("admin.databaseRestartConfirm"))) return;
          void restart.run(async () => {
            await api("/admin/database-restart", { method: "POST", body: {} });
            return t("admin.databaseRestartQueued");
          });
        }}
      >
        {t("admin.databaseRestart")}
      </Button>
      {restart.note}
      <Async q={q}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>{t("admin.databaseIdle")}</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr>
                    <th>{t("admin.databaseQuery")}</th>
                    <th>{t("admin.databaseBackend")}</th>
                    <th>{t("admin.databaseWait")}</th>
                    <th>{t("admin.databaseProcesses")}</th>
                    <th>{t("admin.databaseOldest")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={JSON.stringify([row.queryId, row.backendType, row.waitType])}>
                      <td>{row.queryId ?? t("admin.databaseUnknown")}</td>
                      <td>
                        {t(row.backendType === "parallel worker" ? "admin.databaseParallel" : "admin.databaseClient")}
                      </td>
                      <td>{row.waitType ?? t("admin.databaseNoWait")}</td>
                      <td>{num(row.processes)}</td>
                      <td>{row.oldestSeconds === null ? t("admin.databaseUnknown") : num(row.oldestSeconds)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Async>
    </Section>
  );
}

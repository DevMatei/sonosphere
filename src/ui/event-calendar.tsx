import { Suspense, useState } from "react";
import { Spinner } from "../icons";
import { t } from "../i18n";
import { Button } from "../kit";
import { api, useApi } from "../lib";
import { Async, useAction } from "./base";
import { CopyField } from "./copy-field";

const path = "/me/event-calendar";

export function EventCalendar() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <Button kind="btn ghost small" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t("events.attendingCalendar")}
      </Button>
      {open && (
        <Suspense fallback={<Spinner />}>
          <CalendarFeed />
        </Suspense>
      )}
    </div>
  );
}

function CalendarFeed() {
  const [url, setUrl] = useState("");
  const q = useApi<{ active: boolean }>(path);
  const action = useAction({ immediate: true });
  const create = () =>
    action.run(async () => {
      const result = await api<{ url: string }>(path, { method: "POST" });
      q.setData({ active: true });
      setUrl(result.url);
    });
  const revoke = () =>
    action.run(async () => {
      await api(path, { method: "DELETE" });
      q.setData({ active: false });
      setUrl("");
    });

  return (
    <Async q={q}>
      {({ active }) => (
        <div className="form card near-form">
          <p>{t("events.calendarHelp")}</p>
          {url && <CopyField label={t("events.calendarUrl")} value={url} />}
          <div className="row">
            <Button kind="btn small" loading={action.busy} onClick={create}>
              {t(active ? "events.replaceCalendar" : "events.createCalendar")}
            </Button>
            {active && (
              <Button kind="btn ghost small" disabled={action.busy} onClick={revoke}>
                {t("events.revokeCalendar")}
              </Button>
            )}
          </div>
          {action.note}
        </div>
      )}
    </Async>
  );
}

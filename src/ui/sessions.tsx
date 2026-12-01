import { Button, useConfirm } from "../kit";
import { api, dateTime, useApi } from "../lib";
import { t } from "../i18n";
import { Async, Section } from "./base";
import type { ActiveSessions } from "../../shared/sessions";
import type { Ok } from "../../shared/auth";

const browsers = [
  [/Edg(?:A|iOS)?\/|Edge\//, "Edge"],
  [/OPR\/|OPiOS\/|Opera\//, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\/|Chromium\//, "Chrome"],
  [/Safari\//, "Safari"],
] as const;

const platforms = [
  [/Android/, "Android"],
  [/iPad|Macintosh.*Mobile\//, "iPadOS"],
  [/iPhone|iPod/, "iOS"],
  [/Windows/, "Windows"],
  [/CrOS/, "ChromeOS"],
  [/Macintosh|Mac OS X/, "macOS"],
  [/Linux/, "Linux"],
] as const;

function device(agent: string): string {
  const browser = browsers.find(([pattern]) => pattern.test(agent))?.[1];
  const os = platforms.find(([pattern]) => pattern.test(agent))?.[1];
  if (browser && os) return t("settings.sessionBrowserOnOs", { browser, os });
  return browser ?? os ?? t("sessions.unknownDevice");
}

export function SessionSettings() {
  const q = useApi<ActiveSessions>("/me/sessions");
  const confirm = useConfirm();
  const revoke = async (body: { id: string } | { others: true }) => {
    await api<Ok>("/me/sessions/revoke", { body });
    q.reload();
  };
  const revokeOthers = () =>
    confirm.ask({
      title: t("settings.signOutOtherSessionsTitle"),
      body: t("settings.signOutOtherSessionsBody"),
      action: t("sessions.signOutOthers"),
      danger: true,
      run: () => revoke({ others: true }),
    });
  return (
    <Section title={t("sessions.sessions")}>
      <Async q={q}>
        {({ items }) => (
          <>
            <ul className="feed">
              {items
                .toSorted((a, b) => Number(b.current) - Number(a.current))
                .map((s) => (
                  <SessionRow key={s.id} session={s} revoke={revoke} ask={confirm.ask} />
                ))}
            </ul>
            {items.some((s) => !s.current) && (
              <Button type="button" kind="btn ghost" onClick={revokeOthers}>
                {t("sessions.signOutOthers")}
              </Button>
            )}
          </>
        )}
      </Async>
      {confirm.dialog}
    </Section>
  );
}

function SessionRow({
  session: s,
  revoke,
  ask,
}: {
  session: ActiveSessions["items"][number];
  revoke: (body: { id: string }) => Promise<void>;
  ask: ReturnType<typeof useConfirm>["ask"];
}) {
  const label = device(s.userAgent);
  const lastActive = t("sessions.lastActive", { date: dateTime(s.lastSeenAt) });
  const activity = [s.ip, lastActive].filter(Boolean).join(" · ");
  const revokeSession = () =>
    ask({
      title: t("settings.signOutSessionTitle"),
      body: t("settings.signOutSessionBody", { device: label, activity }),
      action: t("sessions.signOut"),
      danger: true,
      run: () => revoke({ id: s.id }),
    });

  return (
    <li className="flex flex-wrap items-center gap-3">
      <div className="grow min-w-0">
        <strong>{label}</strong>
        {s.current && <span> · {t("sessions.thisDevice")}</span>}
        <p className="muted small">{activity}</p>
      </div>
      {!s.current && (
        <Button
          type="button"
          kind="btn ghost small"
          aria-label={t("settings.signOutSessionLabel", { device: label, activity })}
          onClick={revokeSession}
        >
          {t("sessions.signOut")}
        </Button>
      )}
    </li>
  );
}

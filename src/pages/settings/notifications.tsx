import { useState } from "react";
import { Link } from "react-router-dom";
import { Button, Input, Select } from "../../kit";
import {
  browserNotificationPermission,
  browserNotificationPreferences,
  saveBrowserNotificationPreferences,
} from "../../browser-notifications";
import { useAuth } from "../../lib";
import { t, tx, type MessageKey } from "../../i18n";
import { Section } from "../../ui/base";
import { EMAIL_KINDS, EMAIL_MODES, type EmailKind } from "../../../shared/notifications";
import { CheckOption, useQueuedProfileSave } from "./shared";

const EMAIL_MODE_LABELS: Record<(typeof EMAIL_MODES)[number][0], MessageKey> = {
  instant: "settings.emailInstant",
  daily: "settings.emailDaily",
  weekly: "settings.emailWeekly",
  off: "settings.emailOff",
};

const EMAIL_KIND_LABELS: Record<EmailKind, MessageKey> = {
  follow: "settings.emailKindFollow",
  shout: "settings.emailKindShout",
  comment: "settings.emailKindComment",
  message: "settings.emailKindMessage",
  eventChange: "settings.emailKindEventChange",
};

function BrowserNotifications({ userId }: { userId: number }) {
  const [preferences, setPreferences] = useState(() => browserNotificationPreferences(userId));
  const [permission, setPermission] = useState(browserNotificationPermission);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const enabled = preferences.enabled && permission === "granted";
  const save = (next: typeof preferences) => {
    saveBrowserNotificationPreferences(userId, next);
    setPreferences(next);
  };
  const toggle = async () => {
    setBusy(true);
    setFailed(false);
    try {
      let current = browserNotificationPermission();
      if (!preferences.enabled && current === "default") current = await Notification.requestPermission();
      setPermission(current);
      if (preferences.enabled || current === "granted") save({ ...preferences, enabled: !preferences.enabled });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title={t("settings.browserNotifications")}>
      <div className="form">
        <p className="muted small">{t("settings.browserNotificationsHint")}</p>
        {permission === "unsupported" && <p>{t("settings.browserNotificationsUnsupported")}</p>}
        {permission === "denied" && <p>{t("settings.browserNotificationsBlocked")}</p>}
        {(preferences.enabled || (permission !== "unsupported" && permission !== "denied")) && (
          <Button type="button" kind="btn ghost" disabled={busy} onClick={toggle}>
            {t(preferences.enabled ? "settings.browserNotificationsDisable" : "settings.browserNotificationsEnable")}
          </Button>
        )}
        {enabled && (
          <CheckOption
            title={t("settings.browserNotificationPreviews")}
            checked={preferences.previews}
            disabled={busy}
            onChange={(previews) => {
              setFailed(false);
              try {
                save({ ...preferences, previews });
              } catch {
                setFailed(true);
              }
            }}
          >
            {t("settings.browserNotificationPreviewsHint")}
          </CheckOption>
        )}
        {failed && <p role="alert">{t("common.somethingWrong")}</p>}
      </div>
    </Section>
  );
}

export function NotificationSettings() {
  const { me } = useAuth();
  const { note, queue } = useQueuedProfileSave();
  const [notifyPopups, setNotifyPopups] = useState(me!.notifyPopups);
  const [emailNotify, setEmailNotify] = useState(me!.emailNotify);
  const [emailMuted, setEmailMuted] = useState(me!.emailMuted);
  const off = emailNotify === "off";
  const muted = new Set(emailMuted);
  const toggle = (k: string, on: boolean) => {
    const next = on ? emailMuted.filter((x) => x !== k) : [...emailMuted, k];
    setEmailMuted(next);
    queue({ emailMuted: next });
  };
  return (
    <>
      <Section title={t("settings.onScreenAlerts")}>
        <div className="form">
          <CheckOption
            title={t("settings.notifyPopups")}
            checked={notifyPopups}
            onChange={(on) => {
              setNotifyPopups(on);
              queue({ notifyPopups: on });
            }}
          >
            {t("settings.notifyPopupsHint")}
          </CheckOption>
        </div>
      </Section>
      {!me!.impersonating && <BrowserNotifications key={me!.id} userId={me!.id} />}
      <Section title={t("settings.emailNotifications")}>
        <div className="form">
          {!me!.emailVerified && (
            <p className="muted small">
              {tx("settings.emailUnconfirmed", {
                email: me!.email,
                account: <Link to="/settings/account">{t("settings.tabAccount")}</Link>,
              })}
            </p>
          )}
          <label>
            {t("settings.sendMeEmails")}
            <Select
              label={t("settings.emailFrequency")}
              value={emailNotify}
              onChange={(v) => {
                setEmailNotify(v);
                queue({ emailNotify: v });
              }}
              options={EMAIL_MODES.map(([v]) => [v, t(EMAIL_MODE_LABELS[v])])}
            />
          </label>
          {emailNotify !== "instant" && !off && (
            <p className="muted small">
              {emailNotify === "daily" ? t("settings.digestDaily") : t("settings.digestWeekly")}
            </p>
          )}
          <p className="field-label">{t("settings.emailMeWhen")}</p>
          {EMAIL_KINDS.map(([k]) => (
            <label key={k} className="check">
              <Input
                type="checkbox"
                checked={!off && !muted.has(k)}
                disabled={off}
                onChange={(e) => toggle(k, e.target.checked)}
              />{" "}
              {t(EMAIL_KIND_LABELS[k])}
            </label>
          ))}
          {note}
        </div>
      </Section>
    </>
  );
}

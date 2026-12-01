import { useState } from "react";
import { Link } from "react-router-dom";
import { Input, Select } from "../../kit";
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
};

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
          {me!.emailNotify !== "instant" && !off && (
            <p className="muted small">
              {me!.emailNotify === "daily" ? t("settings.digestDaily") : t("settings.digestWeekly")}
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

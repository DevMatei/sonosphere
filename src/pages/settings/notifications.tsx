import { Link } from "react-router-dom";
import { Input, Select } from "../../kit";
import { useAuth } from "../../lib";
import { t, tx, type MessageKey } from "../../i18n";
import { Section } from "../../ui/base";
import { EMAIL_KINDS, EMAIL_MODES, type EmailKind } from "../../../shared/notifications";
import { CheckOption, useSaveProfile } from "./shared";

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
  const { act, save } = useSaveProfile({ immediate: true });
  const off = me!.emailNotify === "off";
  const muted = new Set(me!.emailMuted);
  const toggle = (k: string, on: boolean) => {
    const emailMuted = on ? me!.emailMuted.filter((x) => x !== k) : [...me!.emailMuted, k];
    save({ emailMuted });
  };
  return (
    <>
      <Section title={t("settings.onScreenAlerts")}>
        <div className="form">
          <CheckOption
            title={t("settings.notifyPopups")}
            checked={me!.notifyPopups}
            disabled={act.busy}
            onChange={(notifyPopups) => save({ notifyPopups })}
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
              value={me!.emailNotify}
              disabled={act.busy}
              onChange={(v) => save({ emailNotify: v })}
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
                disabled={off || act.busy}
                onChange={(e) => toggle(k, e.target.checked)}
              />{" "}
              {t(EMAIL_KIND_LABELS[k])}
            </label>
          ))}
          {act.note}
        </div>
      </Section>
    </>
  );
}

import { lazy } from "react";
import { NavLink, useParams } from "react-router-dom";
import { useAuth, useTitle } from "../lib";
import { t, type MessageKey } from "../i18n";
import { Pane } from "../ui/base";
import { AppearanceSettings } from "./settings/appearance";
import { NotificationSettings } from "./settings/notifications";
import { PrivacySettings } from "./settings/privacy";
import { InviteSettings, ProfileSettings } from "./settings/profile";

const AccountSettings = lazy(() => import("./settings/account").then((m) => ({ default: m.AccountSettings })));
const AppSettings = lazy(() => import("./settings/applications").then((m) => ({ default: m.AppSettings })));
const DataSettings = lazy(() => import("./settings/data").then((m) => ({ default: m.DataSettings })));

const TABS: [string, MessageKey][] = [
  ["", "settings.tabProfile"],
  ["/appearance", "settings.appearance"],
  ["/privacy", "settings.tabPrivacy"],
  ["/notifications", "settings.tabNotifications"],
  ["/account", "settings.tabAccount"],
  ["/applications", "settings.tabApplications"],
  ["/data", "settings.tabData"],
];

export function Settings() {
  const tab = useParams().tab || "profile";
  const { me } = useAuth();
  useTitle(t("settings.title"));
  return (
    <div className="wrap page">
      <h1 className="page-title">{t("settings.title")}</h1>
      <nav className="tabs">
        {TABS.map(([p, l]) => (
          <NavLink key={p} to={`/settings${p}`} end>
            {t(l)}
          </NavLink>
        ))}
      </nav>
      <div className={tab === "appearance" ? undefined : "narrow-col"}>
        <Pane key={me?.id}>
          {tab === "profile" && <ProfileSettings />}
          {tab === "profile" && <InviteSettings />}
          {tab === "appearance" && <AppearanceSettings />}
          {tab === "privacy" && <PrivacySettings />}
          {tab === "notifications" && <NotificationSettings />}
          {tab === "account" && <AccountSettings />}
          {tab === "applications" && <AppSettings />}
          {tab === "data" && <DataSettings />}
        </Pane>
      </div>
    </div>
  );
}

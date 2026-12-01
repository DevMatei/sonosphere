import { CheckIcon } from "../../icons";
import { api, useAuth } from "../../lib";
import { t, type MessageKey } from "../../i18n";
import { changeTheme, type ThemePref } from "../../theme";
import { Section, useAction } from "../../ui/base";
import CosmeticsSettings from "../../ui/cosmetics-settings";
import type { ProfileSaved } from "../../../shared/account";
import { useSaveProfile } from "./shared";

const THEMES: [ThemePref, MessageKey][] = [
  ["light", "settings.themeLight"],
  ["system", "settings.themeAutomatic"],
  ["dark", "settings.themeDark"],
];

function ThemeSettings() {
  const { me, setMe } = useAuth();
  const act = useAction();
  const profileTheme = useSaveProfile();
  const useProfileTheme = me!.useProfileTheme ?? false;

  // Applied optimistically; rolled back if saving fails.
  const pick = (theme: ThemePref) => {
    const was = me!;
    if (theme === was.theme) return;
    act.run(async () => {
      await changeTheme(theme, () => setMe({ ...was, theme }));
      try {
        const r = await api<ProfileSaved>("/me", { method: "PATCH", body: { theme } });
        setMe(r.user);
      } catch (e) {
        setMe(was);
        throw e;
      }
    });
  };

  return (
    <Section title={t("settings.appearance")}>
      <div className="theme-pick" role="group" aria-label={t("settings.theme")}>
        {THEMES.map(([v, name]) => (
          <button key={v} type="button" aria-pressed={me!.theme === v} onClick={() => pick(v)}>
            {t(name)}
          </button>
        ))}
      </div>
      {act.note}
      <button
        type="button"
        role="checkbox"
        aria-checked={useProfileTheme}
        disabled={profileTheme.act.busy}
        className="profile-theme-check"
        onClick={() => profileTheme.save({ useProfileTheme: !useProfileTheme })}
      >
        <span className="profile-theme-check-box" aria-hidden="true">
          {useProfileTheme && <CheckIcon />}
        </span>
        <span>{t("settings.useProfileTheme")}</span>
      </button>
      {profileTheme.act.note}
    </Section>
  );
}

export function AppearanceSettings() {
  return (
    <>
      <div className="narrow-col">
        <ThemeSettings />
      </div>
      <div id="cosmetics">
        <CosmeticsSettings />
      </div>
    </>
  );
}

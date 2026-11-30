import { Button, Select } from "../../kit";
import { api, useApi, useAuth } from "../../lib";
import { t, type MessageKey } from "../../i18n";
import { Async, Section } from "../../ui/base";
import { UserList } from "../../ui/lists";
import type { BlockResult, Blocks } from "../../../shared/blocks";
import { CheckOption, useSaveProfile } from "./shared";

const DM_POLICIES: [string, MessageKey][] = [
  ["everyone", "settings.dmEveryone"],
  ["requests", "settings.dmRequests"],
  ["following", "settings.dmFollowing"],
  ["nobody", "settings.dmNobody"],
];

export function PrivacySettings() {
  const { me } = useAuth();
  const { act, save } = useSaveProfile();
  return (
    <>
      <Section title={t("settings.privacy")}>
        <div className="form">
          <CheckOption
            title={t("settings.hideRecent")}
            checked={me!.hideRecent || me!.privateListening}
            disabled={me!.privateListening}
            onChange={(hideRecent) => save({ hideRecent })}
          >
            {t("settings.hideRecentHint")}
          </CheckOption>
          <CheckOption
            title={t("settings.privateListening")}
            checked={me!.privateListening}
            onChange={(privateListening) => save({ privateListening })}
          >
            {t("settings.privateListeningHint")}
          </CheckOption>
          <CheckOption
            title={t("settings.shoutsEnabled")}
            checked={me!.shoutsEnabled}
            onChange={(shoutsEnabled) => save({ shoutsEnabled })}
          >
            {t("settings.shoutsEnabledHint")}
          </CheckOption>
          <label>
            {t("settings.dmPolicy")}
            <Select
              label={t("settings.dmPolicyLabel")}
              value={me!.dmPolicy}
              onChange={(v) => save({ dmPolicy: v })}
              options={DM_POLICIES.map(([v, l]) => [v, t(l)])}
            />
          </label>
          {act.note}
        </div>
      </Section>
      <BlockedUsers />
    </>
  );
}

function BlockedUsers() {
  const q = useApi<Blocks>("/blocks");
  const unblock = (username: string) => api<BlockResult>("/block", { body: { username, block: false } }).then(q.reload);
  return (
    <Section title={t("settings.blockedUsers")}>
      <p className="muted small">{t("settings.blockedHint")}</p>
      <Async q={q}>
        {(d) =>
          d.items.length ? (
            <UserList
              items={d.items}
              extra={(u) => (
                <span>
                  <Button kind="link small" type="button" onClick={() => unblock(u.username)}>
                    {t("settings.unblock")}
                  </Button>
                </span>
              )}
            />
          ) : (
            <p className="muted">{t("settings.noBlocks")}</p>
          )
        }
      </Async>
    </Section>
  );
}

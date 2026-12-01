import { DISCORD_INVITE } from "../../shared/discord";
import { DropdownMenu, DropdownMenuItem } from "@astryxdesign/core/DropdownMenu";
import { useEffect, useRef, type ComponentProps } from "react";
import { useNavigate } from "react-router-dom";
import { Ico } from "../icons";
import { api, useAuth, userUrl, type Me, type Ok } from "../lib";
import { t } from "../i18n";
import { useUnread } from "../unread";

export default function AccountMenu({
  viewer: me,
  button,
  initiallyOpen = false,
}: {
  viewer: Me;
  button: ComponentProps<typeof DropdownMenu>["button"];
  initiallyOpen?: boolean;
}) {
  const host = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!initiallyOpen) return;
    const trigger = host.current?.querySelector("button");
    trigger?.focus();
    trigger?.click();
  }, []);
  const nav = useNavigate();
  const { setMe } = useAuth();
  const { unread, dm } = useUnread(me);
  const dmCount = dm.unread + dm.requests;
  const logout = () =>
    api<Ok>("/auth/logout", { body: {} }).then(() => {
      setMe(null);
      nav("/");
    });
  return (
    <span ref={host} className="contents">
      <DropdownMenu
        placement="below"
        alignment="end"
        hasChevron={false}
        menuWidth={200}
        menuMaxHeight={480}
        button={button}
      >
        <DropdownMenuItem icon={<Ico.User />} label={t("common.profile")} href={userUrl(me.username)} />
        <DropdownMenuItem icon={<Ico.Library />} label={t("common.library")} href={`${userUrl(me.username)}/library`} />
        <DropdownMenuItem
          icon={<Ico.Reports />}
          label={t("common.listeningReports")}
          href={`${userUrl(me.username)}/listening-report/week`}
        />
        <DropdownMenuItem icon={<Ico.Recommended />} label={t("common.recommended")} href="/recommended" />
        <DropdownMenuItem
          icon={<Ico.Chat />}
          label={dmCount > 0 ? t("common.messagesCount", { count: dmCount }) : t("common.messages")}
          href={!dm.unread && dm.requests ? "/messages/requests" : "/messages"}
        />
        <DropdownMenuItem
          icon={<Ico.Inbox />}
          label={unread > 0 ? t("common.inboxCount", { count: unread }) : t("common.inbox")}
          href="/inbox"
        />
        <DropdownMenuItem icon={<Ico.Scrobble />} label={t("common.scrobble")} href="/scrobble" />
        <DropdownMenuItem icon={<Ico.Settings />} label={t("common.settings")} href="/settings" />
        {me.admin && (
          <DropdownMenuItem
            icon={<Ico.Shield />}
            label={me.openReports > 0 ? t("common.adminCount", { count: me.openReports }) : t("common.admin")}
            href={me.openReports > 0 ? "/admin/reports" : "/admin"}
          />
        )}
        <DropdownMenuItem icon={<Ico.Discord />} label={t("common.joinDiscord")} href={DISCORD_INVITE} />
        <DropdownMenuItem icon={<Ico.LogOut />} label={t("common.logOut")} onClick={logout} />
      </DropdownMenu>
    </span>
  );
}

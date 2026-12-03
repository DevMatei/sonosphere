import { Link } from "react-router-dom";
import { albumUrl, artistUrl, userUrl } from "../lib";
import { NEW_RELEASE, type NewReleaseNotice } from "../../shared/releases";
import type { Notification } from "../../shared/notifications";
import { shoutLink } from "../../shared/notification-links";
import { UserLabels } from "./user-labels";
import { Username } from "./username";
import { locale, t, tx } from "../i18n";
import { EVENT_CHANGE, eventNoticeDetails, eventNoticePath, type EventNotice } from "../../shared/event-notifications";

// `data` is free-form JSON, so anything that isn't a string reads as empty.
const text = (v: unknown) => (typeof v === "string" ? v : "");

function Quote({ body }: { body: string }) {
  if (!body) return null;
  return (
    <>
      : <span className="muted">“{body}”</span>
    </>
  );
}

export function NoticeText({ n, me }: { n: Notification; me: string }) {
  if (n.type === EVENT_CHANGE) {
    const change = n.data as EventNotice;
    const { schedule, location } = eventNoticeDetails(change, locale());
    const title = change.cancelled ? (
      <strong>{change.title}</strong>
    ) : (
      <Link to={eventNoticePath(change)}>{change.title}</Link>
    );
    const unknown = t("messages.eventLocationUnknown");
    return (
      <span>
        {tx(change.cancelled ? "messages.notifyEventCancelled" : "messages.notifyEventChange", { title })}
        {schedule && <> {t("messages.eventScheduleChange", { before: schedule[0], after: schedule[1] })}</>}
        {location && (
          <> {t("messages.eventLocationChange", { before: location[0] || unknown, after: location[1] || unknown })}</>
        )}
      </span>
    );
  }
  if (n.type === NEW_RELEASE) {
    const release = n.data as NewReleaseNotice;
    return (
      <span>
        {tx("messages.notifyNewRelease", {
          artist: <Link to={artistUrl(release.artist)}>{release.artist}</Link>,
          title: <Link to={albumUrl(release.artist, release.title)}>{release.title}</Link>,
        })}
      </span>
    );
  }
  const username = n.actor.username;
  const actor = username ? (
    <>
      <Link className="strong inline" to={userUrl(username)}>
        <Username user={n.actor} />
      </Link>
      <UserLabels name={username} />
    </>
  ) : (
    <span className="strong inline">{t("messages.someone")}</span>
  );
  if (n.type === "comment") {
    return (
      <span>
        {tx(n.data.reply ? "messages.notifyCommentReply" : "messages.notifyComment", {
          actor,
          title: (
            <Link
              to={shoutLink(
                `${userUrl(text(n.data.owner) || text(n.data.journalUsername) || me)}/journal/${String(n.data.journalId)}`,
                n.data.shoutId
              )}
            >
              {text(n.data.title)}
            </Link>
          ),
        })}
        <Quote body={text(n.data.body)} />
      </span>
    );
  }
  if (n.type === "follow") return <span>{tx("messages.notifyFollow", { actor })}</span>;
  if (n.type === "message") {
    const link = text(n.data.link);
    return (
      <span>
        {tx("messages.notifyMessage", { actor })} {link && <Link to={link}>{t("messages.openConversation")}</Link>}
      </span>
    );
  }
  // a reply on a catalogue page, event, playlist or picture carries a link to where it was posted
  if (text(n.data.link)) {
    return (
      <span>
        {tx("messages.notifyPageReply", {
          actor,
          page: <Link to={shoutLink(text(n.data.link), n.data.shoutId)}>{text(n.data.title)}</Link>,
        })}
        <Quote body={text(n.data.body)} />
      </span>
    );
  }
  return (
    <span>
      {tx(n.data.reply ? "messages.notifyWallReply" : "messages.notifyWall", {
        actor,
        wall: (
          <Link
            to={shoutLink(`${userUrl(text(n.data.owner) || text(n.data.wallUsername) || me)}/wall`, n.data.shoutId)}
          >
            {n.data.reply ? t("messages.aWall") : t("messages.yourWall")}
          </Link>
        ),
      })}
      <Quote body={text(n.data.body)} />
    </span>
  );
}

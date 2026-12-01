import { Link, Navigate, useNavigate } from "react-router-dom";
import { t } from "../../i18n";
import { api, mutate, useApi } from "../../lib";
import { useTurnstile } from "../../ui/turnstile";
import type { DmSent, DmWith } from "../../../shared/dm";
import { place, refreshUnblockedUser } from "../../dm";
import { Blocked, Composer, Head, setBlocked } from "./shared";

// Nothing exists on the server until the first message is sent.
export function NewConversation({ name }: { name: string }) {
  const path = `/dm/with?name=${encodeURIComponent(name)}`;
  const q = useApi<DmWith>(path);
  const nav = useNavigate();
  if (q.error) {
    return (
      <div className="dm-blank muted">
        <p>{q.error.message}</p>
        <Link to="/messages">{t("messages.backToMessages")}</Link>
      </div>
    );
  }
  const d = q.data;
  if (!d) return null;
  if (d.threadId) return <Navigate to={`/messages/${d.threadId}`} replace />;
  const username = d.user.username;

  const send = async (body: string, turnstile?: string) => {
    const r = await api<DmSent>("/dm/send", { body: { to: username, body, turnstile } });
    mutate<DmWith>(path, (x) => ({ ...x, threadId: r.thread.id }));
    place(r.thread);
    nav(`/messages/${r.thread.id}`, { replace: true });
  };

  const unblock = async () => {
    await setBlocked(username, false);
    refreshUnblockedUser(username, path);
  };

  let intro: string = d.why;
  if (d.can) {
    intro = d.request ? t("messages.requestIntro", { name: username }) : t("messages.sayHello", { name: username });
  }

  return (
    <>
      <Head user={d.user} back="/messages" />
      <div className="dm-scroll">{!d.blocked && <p className="dm-start muted small">{intro}</p>}</div>
      {d.blocked && <Blocked name={username} onUnblock={unblock} />}
      {d.can &&
        (d.human ? (
          <HumanComposer key={username} onSend={send} name={username} />
        ) : (
          <Composer key={username} onSend={send} max={2000} placeholder={t("messages.messageTo", { name: username })} />
        ))}
    </>
  );
}

// First messages to someone who doesn't follow you need the robot check.
function HumanComposer({
  onSend,
  name,
}: {
  onSend: (body: string, turnstile?: string) => Promise<void>;
  name: string;
}) {
  const robot = useTurnstile("dm");
  const send = async (body: string) => onSend(body, (await robot.check()) || undefined);
  return (
    <>
      {robot.view}
      <Composer onSend={send} max={2000} placeholder={t("messages.messageTo", { name })} />
    </>
  );
}

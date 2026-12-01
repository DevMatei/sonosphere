import { confirmed, need } from "../guards";
import { ipOf, limit, missing, Router } from "../http";
import { requestLocale } from "../i18n";
import { onClientMessage } from "../realtime";
import { checkTurnstile } from "../auth/turnstile";
import { requireUser } from "../users/service";
import * as dm from "./service";
import * as groups from "./groups";
import { linkFor, linkPicture } from "./links";
import { MESSAGE_END, messageCursor } from "./search";
import type {
  DmAccepted,
  DmDone,
  DmGroupCandidates,
  DmGroupMessage,
  DmGroupPage,
  DmGroupSent,
  DmLink,
  DmList,
  DmMute,
  DmMessageContext,
  DmReacted,
  DmSearchPage,
  DmSent,
  DmThreadPage,
  DmUnsent,
  DmWith,
} from "../../shared/dm";

export const router = new Router();

const LIST_PAGE = 100;

const before = (c: { q: URLSearchParams }) => Number(c.q.get("before")) || 2 ** 31 - 1;

// Threads and groups share one list ordered by their last message, paged together with `before`.
router.get<DmList>("/api/dm", async (c) => {
  const me = need(c);
  const box = c.q.get("box") === "requests" ? "requests" : "inbox";
  const cursor = Number(c.q.get("before"));
  const from = Number.isSafeInteger(cursor) && cursor > 0 ? cursor : 2 ** 31 - 1;
  const [threads, gs] = await Promise.all([
    dm.list(me, box, from, LIST_PAGE + 1),
    box === "inbox" ? groups.list(me, from, LIST_PAGE + 1) : [],
  ]);
  const ats = [...threads.items, ...gs].map((x) => x.at).sort((a, b) => b - a);
  // everything at the boundary second goes on this page, so the next one can start strictly before it
  const last = ats.length > LIST_PAGE ? ats[LIST_PAGE - 1]! : 0;
  const kept = <T extends { at: number }>(xs: T[]) => xs.filter((x) => x.at >= last);
  return { ...threads, items: kept(threads.items), groups: kept(gs), more: ats.some((at) => at < last) };
});

router.get<DmWith>("/api/dm/with", async (c) => {
  const me = need(c);
  return dm.withUser(requestLocale(c.req), me, await requireUser(c.q.get("name")));
});

router.get<DmThreadPage>("/api/dm/thread/:id", (c) => dm.page(requestLocale(c.req), need(c), c.params[0], before(c)));
router.get<DmSearchPage>("/api/dm/thread/:id/search", (c) =>
  dm.search(need(c), c.params[0], c.q.get("q") ?? "", messageCursor(c.q.get("before"), MESSAGE_END))
);
router.get<DmMessageContext>("/api/dm/thread/:id/context/:message", (c) =>
  dm.context(need(c), c.params[0], messageCursor(c.params[1], 0))
);

router.post<DmSent>("/api/dm/send", async (c) => {
  const me = confirmed(need(c));
  if (c.body.thread != null) return dm.sendToThread(me, c.body.thread, c.body.body);
  const to = await requireUser(String(c.body.to ?? ""));
  if (await dm.firstContact(me, to)) await checkTurnstile(c.body.turnstile, ipOf(c.req), "dm");
  return dm.send(me, to, c.body.body);
});

router.post<DmDone>("/api/dm/thread/:id/read", (c) => dm.read(need(c), c.params[0], c.body.upTo));
router.post<DmMute>("/api/dm/thread/:id/mute", (c) => dm.mute(need(c), c.params[0], c.body.muted));
router.post<DmAccepted>("/api/dm/thread/:id/accept", (c) => dm.accept(need(c), c.params[0]));
router.post<DmDone>("/api/dm/thread/:id/decline", (c) => dm.decline(need(c), c.params[0]));
router.delete<DmDone>("/api/dm/thread/:id", (c) => dm.clear(need(c), c.params[0]));
router.delete<DmUnsent>("/api/dm/message/:id", (c) => dm.unsend(need(c), c.params[0]));
router.post<DmReacted>("/api/dm/message/:id/react", (c) => dm.react(need(c), c.params[0], c.body.emoji));

router.get<DmGroupCandidates>("/api/dm/group/candidates", (c) => groups.candidates(need(c), c.q.get("group")));
router.post<DmGroupSent>("/api/dm/group", (c) => groups.create(confirmed(need(c)), c.body.title, c.body.users));
router.get<DmGroupPage>("/api/dm/group/:id", (c) => groups.page(requestLocale(c.req), need(c), c.params[0], before(c)));
router.get<DmSearchPage>("/api/dm/group/:id/search", (c) =>
  groups.search(need(c), c.params[0], c.q.get("q") ?? "", messageCursor(c.q.get("before"), MESSAGE_END))
);
router.get<DmMessageContext<DmGroupMessage>>("/api/dm/group/:id/context/:message", (c) =>
  groups.context(need(c), c.params[0], messageCursor(c.params[1], 0))
);
router.post<DmGroupSent>("/api/dm/group/:id/send", (c) => groups.send(confirmed(need(c)), c.params[0], c.body.body));
router.post<DmDone>("/api/dm/group/:id/read", (c) => groups.read(need(c), c.params[0], c.body.upTo));
router.post<DmMute>("/api/dm/group/:id/mute", (c) => groups.mute(need(c), c.params[0], c.body.muted));
router.post<DmGroupSent>("/api/dm/group/:id/title", (c) => groups.rename(need(c), c.params[0], c.body.title));
router.post<DmGroupSent>("/api/dm/group/:id/members", (c) =>
  groups.addMember(confirmed(need(c)), c.params[0], c.body.user)
);
router.delete<DmGroupSent>("/api/dm/group/:id/members/:user", (c) =>
  groups.removeMember(need(c), c.params[0], c.params[1])
);
router.post<DmGroupSent>("/api/dm/group/:id/owner", (c) => groups.makeOwner(need(c), c.params[0], c.body.user));
router.post<DmDone>("/api/dm/group/:id/leave", (c) => groups.leave(need(c), c.params[0]));
router.delete<DmUnsent>("/api/dm/group/message/:id", (c) => groups.unsend(need(c), c.params[0]));
router.post<DmReacted>("/api/dm/group/message/:id/react", (c) => groups.react(need(c), c.params[0], c.body.emoji));

router.get<DmLink>("/api/dm/link", (c) => linkFor(need(c), c.q));
router.get("/api/dm/link/picture/:id", async (c) => {
  need(c);
  await limit(`dmlink-pic:${ipOf(c.req)}`, 600, 3600, "tooManyRequests");
  const id = c.params[0] ?? "";
  if (!/^[0-9a-f]{32}$/.test(id)) missing("imageNotFound");
  const data = (await linkPicture(id)) ?? missing("imageNotFound");
  return new Response(data, { headers: { "Content-Type": "image/webp", "Cache-Control": "private, no-store" } });
});

export function startDm(): void {
  onClientMessage((userId, msg) => {
    if (msg.t !== "typing") return;
    const relay = msg.group
      ? groups.relayGroupTyping(userId, Number(msg.group) || 0)
      : dm.relayTyping(userId, Number(msg.thread) || 0);
    relay.catch((e) => console.error(e));
  });
}

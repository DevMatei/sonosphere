import { t } from "./i18n";
import { invalidate, invalidateMatching, mutate, type LiveEvent } from "./lib";
import type {
  DmGroup,
  DmGroupMessage,
  DmGroupPage,
  DmList,
  DmMessage,
  DmReaction,
  DmThread,
  DmThreadPage,
} from "../shared/dm";

export type Msg = DmMessage;
export type Thread = DmThread;
export type ThreadReply = DmThreadPage;
export type ListReply = DmList;
export const INBOX = "/dm";
export const REQUESTS = "/dm?box=requests";
export const threadPath = (id: number | string) => `/dm/thread/${id}`;
export const groupPath = (id: number | string) => `/dm/group/${id}`;

export function refreshUnblockedUser(username: string, conversation: string) {
  const name = username.toLowerCase();
  invalidateMatching((path) => {
    if (path === INBOX || path === REQUESTS || path === "/blocks" || path === conversation) return true;
    const [endpoint, query] = path.split("?", 2);
    if (endpoint.startsWith("/dm/group/")) return true;
    return (
      (endpoint === "/dm/with" || endpoint === "/user") &&
      new URLSearchParams(query).get("name")?.toLowerCase() === name
    );
  });
}

/** A change made on this tab (after a send or an unsend), applied the same way as the matching server event. */
type LocalChange =
  | { t: "dm"; thread: Thread; message: Msg }
  | { t: "dm-deleted"; threadId: number; id: number }
  | { t: "dm-group"; group: DmGroup; message: DmGroupMessage }
  | { t: "dm-group-gone"; groupId: number }
  | { t: "dm-group-deleted"; groupId: number; id: number }
  | { t: "dm-react"; threadId: number; id: number; reactions: DmReaction[] }
  | { t: "dm-group-react"; groupId: number; id: number; reactions: DmReaction[] };

/** Put a conversation at the top of the list it belongs in, and take it out of the other. */
export function place(t: Thread | null, id = t?.id) {
  for (const path of [INBOX, REQUESTS]) {
    mutate<ListReply>(path, (d) => {
      const rest = d.items.filter((x) => x.id !== id);
      const belongsHere = t && path === (t.incoming ? REQUESTS : INBOX);
      return { ...d, items: belongsHere ? [t, ...rest] : rest };
    });
  }
}

export function placeGroup(g: DmGroup | null, id = g?.id) {
  mutate<ListReply>(INBOX, (d) => {
    const rest = d.groups.filter((x) => x.id !== id);
    return { ...d, groups: g ? [g, ...rest] : rest };
  });
}

const updateLists = (fn: (t: Thread) => Thread) => {
  for (const path of [INBOX, REQUESTS]) {
    mutate<ListReply>(path, (d) => ({ ...d, items: d.items.map(fn) }));
  }
};

export function applyDmEvent(e: LiveEvent | LocalChange) {
  if (e.t === "dm") {
    const { thread, message } = e;
    place(thread);
    mutate<ThreadReply>(threadPath(thread.id), (d) => {
      const known = d.messages.some((m) => m.id === message.id);
      return { ...d, thread, messages: known ? d.messages : [...d.messages, message] };
    });
  } else if (e.t === "dm-thread") {
    const { thread } = e;
    place(thread);
    mutate<ThreadReply>(threadPath(thread.id), (d) => ({ ...d, thread }));
  } else if (e.t === "dm-mute") {
    const { id, muted } = e;
    const update = <T extends { id: number; muted: boolean }>(row: T): T => (row.id === id ? { ...row, muted } : row);
    if (e.kind === "thread") {
      updateLists(update);
      mutate<ThreadReply>(threadPath(id), (d) => ({ ...d, thread: update(d.thread) }));
    } else {
      mutate<ListReply>(INBOX, (d) => ({ ...d, groups: d.groups.map(update) }));
      mutate<DmGroupPage>(groupPath(id), (d) => ({ ...d, group: update(d.group) }));
    }
  } else if (e.t === "dm-deleted") {
    const { id } = e;
    const gone = <M extends Msg | null>(m: M): M =>
      m && m.id === id ? { ...m, body: "", deleted: true, reactions: [] } : m;
    updateLists((t) => ({ ...t, last: gone(t.last) }));
    mutate<ThreadReply>(threadPath(e.threadId), (d) => ({ ...d, messages: d.messages.map(gone) }));
  } else if (e.t === "dm-group") {
    const { message } = e;
    const id = "groupId" in e ? e.groupId : e.group.id;
    const updateGroup = (cached?: DmGroup): DmGroup | undefined => {
      if (!("groupId" in e)) return e.group;
      const details = e.group ?? cached;
      if (!details) return;
      if (cached?.last && cached.last.id > message.id) return { ...cached, ...e.group };
      return { ...details, last: message, at: message.at, unread: e.unread, muted: e.muted };
    };
    let missing = false;
    mutate<ListReply>(INBOX, (d) => {
      const group = updateGroup(d.groups.find((g) => g.id === id));
      if (!group) {
        missing = true;
        return d;
      }
      return { ...d, groups: [group, ...d.groups.filter((g) => g.id !== id)] };
    });
    if (missing) invalidate(INBOX);
    mutate<DmGroupPage>(groupPath(id), (d) => {
      const known = d.messages.some((m) => m.id === message.id);
      const messages = known ? d.messages : [...d.messages, message].sort((a, b) => a.id - b.id);
      return { ...d, group: updateGroup(d.group)!, messages };
    });
  } else if (e.t === "dm-group-gone") {
    placeGroup(null, e.groupId);
  } else if (e.t === "dm-group-deleted") {
    const { id } = e;
    const gone = <M extends DmGroupMessage | null>(m: M): M =>
      m && m.id === id ? { ...m, body: "", deleted: true, reactions: [] } : m;
    mutate<ListReply>(INBOX, (d) => ({ ...d, groups: d.groups.map((g) => ({ ...g, last: gone(g.last) })) }));
    mutate<DmGroupPage>(groupPath(e.groupId), (d) => ({ ...d, messages: d.messages.map(gone) }));
  } else if (e.t === "dm-react") {
    const { id, reactions } = e;
    mutate<ThreadReply>(threadPath(e.threadId), (d) => ({
      ...d,
      messages: d.messages.map((m) => (m.id === id ? { ...m, reactions } : m)),
    }));
  } else if (e.t === "dm-group-react") {
    const { id, reactions } = e;
    mutate<DmGroupPage>(groupPath(e.groupId), (d) => ({
      ...d,
      messages: d.messages.map((m) => (m.id === id ? { ...m, reactions } : m)),
    }));
  } else if (e.t === "dm-read") {
    const { threadId, seen } = e;
    mutate<ThreadReply>(threadPath(threadId), (d) => ({
      ...d,
      thread: { ...d.thread, seen: Math.max(d.thread.seen, seen) },
    }));
    updateLists((t) => (t.id === threadId ? { ...t, seen: Math.max(t.seen, seen) } : t));
  }
}

export function groupName(g: DmGroup, myId: number) {
  if (g.title) return g.title;
  const others = g.members.filter((m) => m.id !== myId).map((m) => m.username);
  return others.length ? others.join(", ") : t("messages.justYou");
}

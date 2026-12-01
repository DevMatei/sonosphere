import { useSyncExternalStore } from "react";
import type { Me } from "./lib";

type Counts = Pick<Me, "unread" | "dm">;
type Snapshot = Counts & { id: number };

const empty: Counts = { unread: 0, dm: { unread: 0, requests: 0 } };
const listeners = new Set<() => void>();
let snapshot: Snapshot | null = null;

const getSnapshot = () => snapshot;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function publish(next: Snapshot | null) {
  if (
    next?.id === snapshot?.id &&
    next?.unread === snapshot?.unread &&
    next?.dm.unread === snapshot?.dm.unread &&
    next?.dm.requests === snapshot?.dm.requests
  )
    return;
  snapshot = next;
  for (const listener of listeners) listener();
}

export function setUnreadViewer(viewer: Me | null) {
  publish(viewer && { id: viewer.id, unread: viewer.unread, dm: viewer.dm });
}

export function updateUnreadCounts(userId: number, counts: Partial<Counts>) {
  if (snapshot?.id === userId) publish({ ...snapshot, ...counts });
}

export function useUnread(viewer: Me | null): Counts {
  const counts = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return counts && counts.id === viewer?.id ? counts : (viewer ?? empty);
}

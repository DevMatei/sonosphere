import type { DmGroup } from "../../../shared/dm";
import { Avatar } from "../../ui/base";

export function GroupAvatar({ g, myId, size }: { g: DmGroup; myId: number; size: number }) {
  const [a, b] = g.members.filter((m) => m.id !== myId);
  if (!b) return <Avatar user={a ?? g.members[0]} size={size} plain />;
  return (
    <span className="dm-group-avatar" style={{ width: size, height: size }} aria-hidden>
      <Avatar user={a} size={Math.round(size * 0.68)} plain />
      <Avatar user={b} size={Math.round(size * 0.68)} plain />
    </span>
  );
}

import { fitsUsername } from "../../shared/users";
import { bad } from "../http";

export function checkUsername(name: unknown, shortest = 3): asserts name is string {
  if (typeof name !== "string" || !fitsUsername(name, shortest)) bad("invalidUsername", { min: shortest });
}
export const USERNAME_COOLDOWN = 7 * 86400;
export const USERNAME_RESERVATION = 14 * 86400;

export function canUndoUsername(
  change: { isUndo: boolean; undoneAt: number | null; releasedAt: number | null; reservedUntil: number } | null,
  at: number
) {
  return (
    !!change && !change.isUndo && change.undoneAt === null && change.releasedAt === null && change.reservedUntil > at
  );
}

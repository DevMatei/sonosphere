import { seal, unseal } from "../seal";
import { digest, now, rid } from "../util";

export const INVITE_KEEP = 30 * 86_400;

type Payload = { purpose: "invite"; inviterId: number; nonce: string; expiresAt: number };

export function makeInviteToken(inviterId: number, at = now()): { token: string; hash: string; expiresAt: number } {
  const nonce = rid(16);
  const expiresAt = at + INVITE_KEEP;
  const payload: Payload = { purpose: "invite", inviterId, nonce, expiresAt };
  return { token: seal(JSON.stringify(payload)), hash: digest(nonce), expiresAt };
}

export function readInviteToken(
  token: string,
  at = now(),
  open: (value: string) => string | null = unseal
): { inviterId: number; hash: string } | null {
  const plain = open(token);
  if (!plain) return null;
  try {
    const payload = JSON.parse(plain) as Partial<Payload>;
    const inviterId = payload.inviterId;
    if (
      payload.purpose !== "invite" ||
      typeof inviterId !== "number" ||
      !Number.isInteger(inviterId) ||
      inviterId <= 0 ||
      typeof payload.nonce !== "string" ||
      !/^[0-9a-f]{32}$/.test(payload.nonce) ||
      typeof payload.expiresAt !== "number" ||
      payload.expiresAt <= at
    )
      return null;
    return { inviterId, hash: digest(payload.nonce) };
  } catch {
    return null;
  }
}

import { expect, test } from "bun:test";
import { digest } from "../util";
import { readInviteToken } from "./token";

const AT = 1_700_000_000;
const NONCE = "0123456789abcdef0123456789abcdef";

const payload = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ purpose: "invite", inviterId: 7, nonce: NONCE, expiresAt: AT + 60, ...extra });

test("reads a signed invite token and hashes its nonce for one-time consumption", () => {
  expect(readInviteToken("token", AT, () => payload())).toEqual({ inviterId: 7, hash: digest(NONCE) });
});

test("rejects expired, malformed, or unrelated tokens", () => {
  expect(readInviteToken("token", AT, () => payload({ expiresAt: AT }))).toBeNull();
  expect(readInviteToken("token", AT, () => payload({ inviterId: 0 }))).toBeNull();
  expect(readInviteToken("token", AT, () => payload({ nonce: "forged" }))).toBeNull();
  expect(readInviteToken("token", AT, () => payload({ purpose: "other" }))).toBeNull();
  expect(readInviteToken("token", AT, () => "not json")).toBeNull();
  expect(readInviteToken("token", AT, () => null)).toBeNull();
});

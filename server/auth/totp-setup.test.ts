import { expect, spyOn, test } from "bun:test";
import * as seal from "../seal";
import { digest, now } from "../util";
import { setupSecret } from "./totp-setup";

const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function ticket(passwordHash: string): string {
  return JSON.stringify({
    purpose: "totp-setup",
    userId: 7,
    session: digest("session"),
    passwordHash,
    secret: SECRET,
    expiresAt: now() + 600,
  });
}

test("passwordless accounts cannot redeem a TOTP setup ticket", () => {
  const unseal = spyOn(seal, "unseal").mockReturnValue(ticket(""));
  try {
    expect(setupSecret("ticket", 7, "session", "")).toBeNull();
    expect(unseal).not.toHaveBeenCalled();
  } finally {
    unseal.mockRestore();
  }
});

test("password accounts keep session and credential binding on setup tickets", () => {
  const unseal = spyOn(seal, "unseal").mockReturnValue(ticket("password-hash"));
  try {
    expect(setupSecret("ticket", 7, "session", "password-hash")).toBe(SECRET);
    expect(setupSecret("ticket", 7, "session", "different-hash")).toBeNull();
    expect(setupSecret("ticket", 7, "different-session", "password-hash")).toBeNull();
  } finally {
    unseal.mockRestore();
  }
});

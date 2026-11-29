import { expect, test } from "bun:test";
import { confirmedBy, passwordMatches } from "./password";

const PASSWORD = "correct horse battery staple";

test("passwordless accounts cannot confirm with a username or other public value", async () => {
  const u = { passwordHash: "" };
  for (const input of ["listener", "LISTENER", "listener@example.com", "", PASSWORD]) {
    expect(await confirmedBy(u, input)).toBe(false);
    expect(await passwordMatches(u, input)).toBe(false);
  }
});

test("password accounts still require the current password", async () => {
  const u = { passwordHash: await Bun.password.hash(PASSWORD, { algorithm: "bcrypt", cost: 4 }) };

  expect(await confirmedBy(u, PASSWORD)).toBe(true);
  expect(await passwordMatches(u, PASSWORD)).toBe(true);
  expect(await confirmedBy(u, "wrong password")).toBe(false);
  expect(await confirmedBy(u, "")).toBe(false);
});

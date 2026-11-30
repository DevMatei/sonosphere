import { expect, test } from "bun:test";
import { authenticatorUri, newTotpSecret, recoveryCodes, totpCode, totpStep } from "./totp-code";

const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

test("TOTP codes match the RFC 6238 vectors", () => {
  expect(totpCode(RFC_SECRET, 1, 8)).toBe("94287082");
  expect(totpCode(RFC_SECRET, 37_037_036, 8)).toBe("07081804");
  expect(totpCode(RFC_SECRET, 0)).toBe("755224");
});

test("a generated secret is 32 base32 characters and differs each time", () => {
  const first = newTotpSecret();
  const second = newTotpSecret();
  expect(first).toMatch(/^[A-Z2-7]{32}$/);
  expect(second).toMatch(/^[A-Z2-7]{32}$/);
  expect(first).not.toBe(second);
});

test("the current, previous and next steps are accepted", () => {
  const now = 1_700_000_000;
  const step = Math.floor(now / 30);
  expect(totpStep(RFC_SECRET, totpCode(RFC_SECRET, step), now)).toBe(step);
  expect(totpStep(RFC_SECRET, totpCode(RFC_SECRET, step - 1), now)).toBe(step - 1);
  expect(totpStep(RFC_SECRET, totpCode(RFC_SECRET, step + 1), now)).toBe(step + 1);
});

test("wrong, malformed and non-string codes are refused", () => {
  const now = 1_700_000_000;
  const step = Math.floor(now / 30);
  const wrong = String(Number(totpCode(RFC_SECRET, step)) + 1).padStart(6, "0");
  expect(totpStep(RFC_SECRET, wrong, now)).toBeNull();
  expect(totpStep(RFC_SECRET, "12345", now)).toBeNull();
  expect(totpStep(RFC_SECRET, "1234567", now)).toBeNull();
  expect(totpStep(RFC_SECRET, "abcdef", now)).toBeNull();
  expect(totpStep(RFC_SECRET, 123456, now)).toBeNull();
  expect(totpStep(RFC_SECRET, null, now)).toBeNull();
});

test("a step at the start of time never looks before zero", () => {
  const code = totpCode(RFC_SECRET, 0);
  expect(totpStep(RFC_SECRET, code, 0)).toBe(0);
});

test("recovery codes are ten distinct 16 character hex strings", () => {
  const codes = recoveryCodes();
  expect(codes).toHaveLength(10);
  expect(new Set(codes).size).toBe(10);
  for (const code of codes) expect(code).toMatch(/^[a-f0-9]{16}$/);
});

test("the authenticator URI carries the secret and issuer", () => {
  const uri = new URL(authenticatorUri(RFC_SECRET, "mary jane"));
  expect(uri.protocol).toBe("otpauth:");
  expect(uri.host).toBe("totp");
  expect(decodeURIComponent(uri.pathname)).toBe("/Sonosphere:mary jane");
  expect(uri.searchParams.get("secret")).toBe(RFC_SECRET);
  expect(uri.searchParams.get("issuer")).toBe("Sonosphere");
  expect(uri.searchParams.get("algorithm")).toBe("SHA1");
  expect(uri.searchParams.get("digits")).toBe("6");
  expect(uri.searchParams.get("period")).toBe("30");
});

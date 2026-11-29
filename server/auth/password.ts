import type { User } from "../users/repo";

type PasswordAccount = Pick<User, "passwordHash">;

export const passwordMatches = async (u: PasswordAccount, password: string): Promise<boolean> =>
  !!u.passwordHash && !!password && Bun.password.verify(password, u.passwordHash);

// A public username proves nothing about who controls an existing session.
export async function confirmedBy(u: PasswordAccount, input: string): Promise<boolean> {
  if (!u.passwordHash) return false;
  return passwordMatches(u, input);
}

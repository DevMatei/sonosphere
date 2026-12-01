import { databaseURL } from "./environment";

if (process.env.DATABASE_URL !== databaseURL) throw new Error("The browser test database is required");

const { createUser } = await import("../server/auth/repo");
const { hashPassword } = await import("../server/auth/service");
const { pg } = await import("../server/db/client");
const username = `e2e${crypto.randomUUID().slice(0, 8)}`;
const password = `start-${crypto.randomUUID()}`;

try {
  const user = await createUser(username, `${username}@example.invalid`, await hashPassword(password), "en", true);
  if (process.argv.includes("--moderator")) {
    const { setRole } = await import("../server/site/repo");
    await setRole(user.id, "moderator");
  }
  await Bun.write(Bun.stdout, JSON.stringify({ username, password }));
} finally {
  await pg.end();
}
// Imported server modules keep background timers alive.
process.exit(0);

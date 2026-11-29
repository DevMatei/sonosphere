import { databaseURL } from "./environment";

if (process.env.DATABASE_URL !== databaseURL) throw new Error("The browser test database is required");

const { createUser } = await import("../server/auth/repo");
const { hashPassword } = await import("../server/auth/service");
const { pg } = await import("../server/db/client");
const username = `e2e${crypto.randomUUID().slice(0, 8)}`;
const password = `start-${crypto.randomUUID()}`;

try {
  await createUser(username, `${username}@example.invalid`, await hashPassword(password), "en", true);
  console.log(JSON.stringify({ username, password }));
} finally {
  await pg.end();
}

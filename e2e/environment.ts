export const baseURL = "http://127.0.0.1:3100";
const postgresHost = process.env.E2E_POSTGRES_HOST ?? "127.0.0.1:55432";
export const databaseURL = `postgres://sonosphere_e2e:sonosphere_e2e@${postgresHost}/sonosphere_e2e`;
export const serverEnv = `DATABASE_URL=${databaseURL} SITE_URL=${baseURL} PORT=3100 PREFLIGHT=1 NODE_ENV=production`;

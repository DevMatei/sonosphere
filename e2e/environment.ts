export const baseURL = "http://127.0.0.1:3100";
export const databaseURL = "postgres://sonosphere_e2e:sonosphere_e2e@127.0.0.1:55432/sonosphere_e2e";
export const serverEnv = `DATABASE_URL=${databaseURL} SITE_URL=${baseURL} PORT=3100 PREFLIGHT=1 NODE_ENV=production TOKEN_KEY=${crypto.randomUUID()}`;

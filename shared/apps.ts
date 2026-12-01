export type ApiApp = {
  id: number;
  name: string;
  description: string;
  apiKey: string;
  secret: string;
  callbackUrl: string;
  createdAt: number;
};
export const SESSION_LABEL_MAX = 60;
export type ApiSession = { key: string; app: string; label: string; createdAt: number; lastUsedAt: number | null };
export type Apps = { items: ApiApp[]; sessions: ApiSession[] };
export type AppInfo = { name: string; description: string; owner: string; callbackUrl: string };
export type AppAuthorized = { token: string; redirect: string | null };
export type AppOk = { ok: true };
export type ListenToken = { token: string };

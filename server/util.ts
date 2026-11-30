export const now = () => Math.floor(Date.now() / 1000);
export const digest = (secret: string) => new Bun.CryptoHasher("sha256").update(secret).digest("hex");
export const norm = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
export const clean = (s: unknown, max = 255) =>
  String(s ?? "")
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, max);
export const rid = (bytes = 16) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("hex");
/** For a LIKE pattern with ESCAPE '\'. */
export const like = (s: string) => `%${s.replace(/[\\%_]/g, (m) => "\\" + m)}%`;
export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const asObject = (v: unknown): Record<string, unknown> | null => (isObject(v) ? v : null);
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const first = async <T>(rows: PromiseLike<T[]>): Promise<T | null> => (await rows)[0] ?? null;

/** Runs the jobs with at most `n` in flight, then rethrows the first failure. */
export async function inParallel(n: number, jobs: readonly (() => Promise<unknown>)[]): Promise<void> {
  let next = 0;
  let failure: unknown;
  const worker = async () => {
    while (next < jobs.length) {
      try {
        await jobs[next++]!();
      } catch (e) {
        failure ??= e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, worker));
  if (failure) throw failure;
}

const NETWORK_ERRORS = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "EAI_AGAIN", "ConnectionClosed"]);

export function isNetworkError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  if (e.name === "TimeoutError" || e.name === "AbortError") return true;
  return "code" in e && typeof e.code === "string" && NETWORK_ERRORS.has(e.code);
}

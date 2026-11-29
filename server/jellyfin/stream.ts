import { pinnedFetch } from "../music/pinned";

export async function fetchStream(
  url: string,
  range: string | null,
  send: typeof pinnedFetch = pinnedFetch
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    return await send(url, {
      headers: range ? { Range: range } : {},
      redirect: "error",
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

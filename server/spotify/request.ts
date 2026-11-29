export type SpotifyMethod = "GET" | "PUT";

type Authorized = (force: boolean) => Promise<RequestInit>;

export async function spotifyFetch(url: string, method: SpotifyMethod, authorized: Authorized): Promise<Response> {
  let res = await fetch(url, { ...(await authorized(false)), method });
  if (res.status === 401) res = await fetch(url, { ...(await authorized(true)), method });
  return res;
}

import type { Permission } from "./access";

export function memberPermission(method: string, path: string): Permission | undefined {
  if (method === "GET") return;
  if (/^\/api\/shouts(?:\/|$)/.test(path)) return "shouts.publish";
  if (/^\/api\/journal(?:\/|$)/.test(path)) return "journals.publish";
  if (/^\/api\/playlists?(?:\/|$)/.test(path)) return "playlists.manage";
  if (/^\/api\/events?(?:\/|$)/.test(path)) return "events.manage";
  if (/^\/api\/dm\/(send|group(?:\/\d+\/send)?$)/.test(path)) return "messages.send";
  if (/^\/api\/dm\/(?:group\/\d+\/(?:title|members|owner)|(?:group\/)?message\/\d+\/react)(?:\/|$)/.test(path))
    return "messages.send";
  if (path === "/api/wiki" || path === "/api/wiki/restore") return "wiki.edit";
  if (/^\/api\/tags(?:\/|$)/.test(path)) return "tags.manage";
  if (/^\/api\/image(?:\/|$)/.test(path) && method === "POST") return "images.upload";
  if (/^\/api\/(scrobbles?|nowplaying|import|love)(?:\/|$)/.test(path)) return "listening.write";
}

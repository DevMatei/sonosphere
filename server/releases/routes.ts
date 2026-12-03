import { need } from "../guards";
import { Router } from "../http";
import { firstScrobble } from "../listening/repo";
import { wantCovers } from "../metadata/wanted";
import { feedback } from "../recommend/service";
import { newReleases } from "./service";
import type { NewReleases } from "../../shared/releases";

export const router = new Router();

router.get<NewReleases>("/api/recommended/releases", async (c) => {
  const u = need(c);
  const [fb, first] = await Promise.all([feedback(u.id), firstScrobble(u.id)]);
  const { recent, upcoming } = await newReleases(u.id, fb);
  return {
    recent: wantCovers(recent, (r) => r.id),
    upcoming: wantCovers(upcoming, (r) => r.id),
    listened: first !== null,
  };
});

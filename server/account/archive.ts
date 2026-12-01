import { eq, sql } from "drizzle-orm";
import { parsePlaybackOrder } from "../../shared/playback";
import { storedProfileLinks } from "../../shared/profile-links";
import { missing } from "../http";
import { db } from "../db/client";
import { albums, artists, journals, playlists, playlistTracks, taggings, tags, tracks, users } from "../db/schema";

export function accountArchive(userId: number) {
  return db.transaction(
    async (tx) => {
      const [profile] = await tx
        .select({
          username: users.username,
          realname: users.realname,
          pronouns: users.pronouns,
          about: users.about,
          country: users.country,
          profileLinks: users.profileLinks,
          imageId: users.imageId,
          bannerId: users.bannerId,
          usernameFont: users.usernameFont,
          profileAccent: users.profileAccent,
          profileAccentEnd: users.profileAccentEnd,
          useProfileTheme: users.useProfileTheme,
          hideRecent: users.hideRecent,
          privateListening: users.privateListening,
          shoutsEnabled: users.shoutsEnabled,
          showCosmetics: users.showCosmetics,
          notifyPopups: users.notifyPopups,
          dmPolicy: users.dmPolicy,
          emailNotify: users.emailNotify,
          emailMuted: users.emailMuted,
          theme: users.theme,
          locale: users.locale,
          playbackOrder: users.playbackOrder,
        })
        .from(users)
        .where(eq(users.id, userId));
      if (!profile) return missing("userNotFound");

      const journalRows = await tx
        .select({
          id: journals.id,
          title: journals.title,
          body: journals.body,
          createdAt: journals.createdAt,
          updatedAt: journals.updatedAt,
        })
        .from(journals)
        .where(eq(journals.userId, userId))
        .orderBy(journals.id);

      const playlistRows = await tx
        .select({
          id: playlists.id,
          title: playlists.title,
          description: playlists.description,
          createdAt: playlists.createdAt,
        })
        .from(playlists)
        .where(eq(playlists.userId, userId))
        .orderBy(playlists.id);

      const entries = await tx
        .select({
          playlistId: playlistTracks.playlistId,
          trackId: tracks.id,
          track: tracks.title,
          artist: artists.name,
          album: albums.title,
          addedAt: playlistTracks.addedAt,
        })
        .from(playlistTracks)
        .innerJoin(playlists, eq(playlists.id, playlistTracks.playlistId))
        .innerJoin(tracks, eq(tracks.id, playlistTracks.trackId))
        .innerJoin(artists, eq(artists.id, tracks.artistId))
        .leftJoin(albums, eq(albums.id, tracks.albumId))
        .where(eq(playlists.userId, userId))
        .orderBy(playlistTracks.playlistId, playlistTracks.position, playlistTracks.id);

      const tagRows = await tx
        .select({
          name: tags.name,
          itemType: taggings.itemType,
          itemId: taggings.itemId,
          artist: artists.name,
          album: albums.title,
          track: tracks.title,
          createdAt: taggings.createdAt,
          weight: taggings.weight,
        })
        .from(taggings)
        .innerJoin(tags, eq(tags.id, taggings.tagId))
        .leftJoin(albums, eq(albums.id, taggings.albumRef))
        .leftJoin(tracks, eq(tracks.id, taggings.trackRef))
        .leftJoin(artists, eq(artists.id, sql`coalesce(${taggings.artistRef}, ${albums.artistId}, ${tracks.artistId})`))
        .where(eq(taggings.userId, userId))
        .orderBy(taggings.tagId, taggings.itemType, taggings.itemId);

      const tracksByPlaylist = new Map(
        playlistRows.map(({ id }) => [id, [] as Omit<(typeof entries)[number], "playlistId">[]])
      );
      for (const { playlistId, ...track } of entries) tracksByPlaylist.get(playlistId)?.push(track);
      const { profileLinks, emailMuted, playbackOrder, ...settings } = profile;
      return {
        version: 1,
        profile: {
          ...settings,
          links: storedProfileLinks(profileLinks),
          emailMuted: emailMuted.split(",").filter(Boolean),
          playbackOrder: parsePlaybackOrder(playbackOrder),
        },
        journals: journalRows,
        playlists: playlistRows.map((playlist) => ({ ...playlist, tracks: tracksByPlaylist.get(playlist.id) ?? [] })),
        tags: tagRows,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" }
  );
}

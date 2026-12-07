import TheMovieDb from '@server/api/themoviedb';
import { MediaType } from '@server/constants/media';
import type Media from '@server/entity/Media';
import {
  MediaNotInServiceError,
  type ReleaseSearchTarget,
} from '@server/lib/mediaReleaseSearch';
import { getRadarrForMedia, getSonarrForMedia } from '@server/lib/mediaService';
import logger from '@server/logger';

export { MediaServiceNotConfiguredError } from '@server/lib/mediaService';

export class EpisodesNotInServiceError extends Error {
  constructor(arrName: string, target: ReleaseSearchTarget) {
    const what = target.episode
      ? `season ${target.season} episode ${target.episode}`
      : `season ${target.season}`;
    super(`${arrName} does not have ${what} of this series`);
    this.name = 'EpisodesNotInServiceError';
  }
}

/**
 * Removes a media item, along with its files, from the Radarr/Sonarr server
 * that manages it.
 *
 * Throws a MediaServiceNotConfiguredError if we are unable to determine which
 * server the item belongs to.
 */
const deleteMediaFile = async (media: Media, is4k = false): Promise<void> => {
  if (media.mediaType === MediaType.MOVIE) {
    const radarr = getRadarrForMedia(media, is4k);

    await radarr.removeMovie(media.tmdbId);
    return;
  }

  const sonarr = getSonarrForMedia(media, is4k);

  const tmdb = new TheMovieDb();
  const series = await tmdb.getTvShow({ tvId: media.tmdbId });
  const tvdbId = series.external_ids.tvdb_id ?? media.tvdbId;

  if (!tvdbId) {
    throw new Error('TVDB ID not found');
  }

  await sonarr.removeSeries(tvdbId);
};

/**
 * Deletes the files of a single season, or a single episode, of a series from
 * Sonarr, leaving the series and the rest of its files alone.
 *
 * The affected episodes are made sure to be monitored, so that a search run
 * afterwards picks up replacements for them.
 *
 * Throws a MediaServiceNotConfiguredError if we cannot tell which server the
 * series belongs to, a MediaNotInServiceError if we know the server but not
 * which series on it this is, and an EpisodesNotInServiceError if Sonarr has no
 * episodes matching the target. Nothing is ever widened to the whole series.
 */
export const deleteEpisodeFiles = async (
  media: Media,
  is4k: boolean,
  target: ReleaseSearchTarget
): Promise<void> => {
  const arrName = `${is4k ? '4K ' : ''}Sonarr`;
  const season = target.season ?? 0;
  const episode = target.episode ?? 0;

  if (season <= 0) {
    throw new Error('A season is required to delete episode files');
  }

  const externalServiceId = is4k
    ? media.externalServiceId4k
    : media.externalServiceId;

  if (externalServiceId == null) {
    throw new MediaNotInServiceError(arrName);
  }

  const sonarr = getSonarrForMedia(media, is4k);
  const episodes = await sonarr.getEpisodes(externalServiceId);

  const matching = episodes.filter(
    (candidate) =>
      candidate.seasonNumber === season &&
      (episode <= 0 || candidate.episodeNumber === episode)
  );

  if (!matching.length) {
    throw new EpisodesNotInServiceError(arrName, { season, episode });
  }

  // One file can hold several episodes, so it is only deleted once.
  const episodeFileIds = [
    ...new Set(
      matching
        .filter((candidate) => candidate.hasFile && candidate.episodeFileId > 0)
        .map((candidate) => candidate.episodeFileId)
    ),
  ];

  if (episodeFileIds.length) {
    await sonarr.deleteEpisodeFiles(episodeFileIds);
  }

  await sonarr.monitorEpisodes(matching.map((candidate) => candidate.id));

  logger.info('Deleted episode files from Sonarr', {
    label: 'Media',
    mediaId: media.id,
    is4k,
    season,
    episode: episode || undefined,
    episodeFileIds,
  });
};

export default deleteMediaFile;

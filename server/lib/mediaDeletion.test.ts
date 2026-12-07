import SonarrAPI from '@server/api/servarr/sonarr';
import { MediaType } from '@server/constants/media';
import Media from '@server/entity/Media';
import {
  deleteEpisodeFiles,
  EpisodesNotInServiceError,
} from '@server/lib/mediaDeletion';
import { MediaNotInServiceError } from '@server/lib/mediaReleaseSearch';
import type { SonarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

type SonarrEpisode = Awaited<ReturnType<SonarrAPI['getEpisodes']>>[number];

let episodes: SonarrEpisode[] = [];

const getEpisodesMock = mock.method(
  SonarrAPI.prototype,
  'getEpisodes',
  async () => episodes
).mock;

const deleteEpisodeFilesMock = mock.method(
  SonarrAPI.prototype,
  'deleteEpisodeFiles',
  async () => undefined
).mock;

const monitorEpisodesMock = mock.method(
  SonarrAPI.prototype,
  'monitorEpisodes',
  async () => undefined
).mock;

const sonarrServer = (
  id: number,
  is4k: boolean,
  isDefault: boolean
): SonarrSettings => ({
  hostname: 'localhost',
  apiKey: 'test-api-key',
  useSsl: false,
  activeProfileId: 1,
  activeProfileName: 'HD',
  activeDirectory: '/media',
  tags: [],
  syncEnabled: false,
  preventSearch: false,
  tagRequests: false,
  overrideRule: [],
  id,
  name: `Sonarr ${id}`,
  port: 8989,
  is4k,
  isDefault,
  seriesType: 'standard',
  animeSeriesType: 'standard',
  enableSeasonFolders: true,
  monitorNewItems: 'all',
});

const settings = getSettings();

beforeEach(() => {
  getEpisodesMock.resetCalls();
  deleteEpisodeFilesMock.resetCalls();
  monitorEpisodesMock.resetCalls();

  episodes = [];
  settings.sonarr = [sonarrServer(0, false, true), sonarrServer(1, true, true)];
});

const series = (fields: Partial<Media> = {}) =>
  new Media({
    id: 2,
    mediaType: MediaType.TV,
    tmdbId: 54321,
    serviceId: 0,
    externalServiceId: 7,
    ...fields,
  });

const episode = (
  seasonNumber: number,
  episodeNumber: number,
  id: number,
  episodeFileId = 0
): SonarrEpisode =>
  ({
    seasonNumber,
    episodeNumber,
    id,
    episodeFileId,
    hasFile: episodeFileId > 0,
  }) as SonarrEpisode;

describe('deleteEpisodeFiles', () => {
  it('deletes only the file of the reported episode', async () => {
    episodes = [
      episode(1, 1, 100, 500),
      episode(1, 2, 101, 501),
      episode(2, 2, 102, 502),
    ];

    await deleteEpisodeFiles(series(), false, { season: 1, episode: 2 });

    assert.deepStrictEqual(
      getEpisodesMock.calls.map((call) => call.arguments),
      [[7]]
    );
    assert.deepStrictEqual(
      deleteEpisodeFilesMock.calls.map((call) => call.arguments),
      [[[501]]]
    );
    assert.deepStrictEqual(
      monitorEpisodesMock.calls.map((call) => call.arguments),
      [[[101]]]
    );
  });

  it('deletes every file in the reported season, and nothing else', async () => {
    episodes = [
      episode(1, 1, 100, 500),
      episode(2, 1, 101, 501),
      episode(2, 2, 102, 502),
      // a multi-episode file shared by two episodes is only deleted once
      episode(2, 3, 103, 503),
      episode(2, 4, 104, 503),
      // not downloaded yet, so there is no file to delete
      episode(2, 5, 105),
    ];

    await deleteEpisodeFiles(series(), false, { season: 2 });

    assert.deepStrictEqual(
      deleteEpisodeFilesMock.calls.map((call) => call.arguments),
      [[[501, 502, 503]]]
    );
    assert.deepStrictEqual(
      monitorEpisodesMock.calls.map((call) => call.arguments),
      [[[101, 102, 103, 104, 105]]]
    );
  });

  it('uses the 4K server and series for the 4K version', async () => {
    episodes = [episode(1, 1, 100, 500)];

    await deleteEpisodeFiles(
      series({ serviceId4k: 1, externalServiceId4k: 99 }),
      true,
      { season: 1, episode: 1 }
    );

    assert.deepStrictEqual(
      getEpisodesMock.calls.map((call) => call.arguments),
      [[99]]
    );
  });

  it('refuses to guess when Sonarr does not have the reported episode', async () => {
    episodes = [episode(1, 1, 100, 500)];

    await assert.rejects(
      deleteEpisodeFiles(series(), false, { season: 1, episode: 2 }),
      EpisodesNotInServiceError
    );
    assert.strictEqual(deleteEpisodeFilesMock.callCount(), 0);
  });

  it('refuses media Seerr cannot match to a Sonarr series', async () => {
    await assert.rejects(
      deleteEpisodeFiles(series({ externalServiceId: undefined }), false, {
        season: 1,
      }),
      MediaNotInServiceError
    );
    assert.strictEqual(deleteEpisodeFilesMock.callCount(), 0);
  });
});

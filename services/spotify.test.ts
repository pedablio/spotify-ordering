import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { type FakeSpotify, startFakeSpotify, track } from '../tests/fakeSpotify'
import { createSpotifyClient, SpotifyError, spotifyConfig } from './spotify'

let fake: FakeSpotify

beforeEach(() => {
  fake = startFakeSpotify()
  spotifyConfig.apiUrl = fake.apiUrl
  spotifyConfig.accountsUrl = fake.accountsUrl
  spotifyConfig.retryDelayMs = 1
})

afterEach(() => {
  fake.stop()
})

const client = (token = 'valid-token', refresh?: string) => createSpotifyClient({ token, refresh })
const tracks = (count: number, prefix = 't') =>
  Array.from({ length: count }, (_, index) => track(`${prefix}${index}`, '2020-01-01'))

describe('listPlaylists', () => {
  test('returns snapshot and total for every playlist across pages', async () => {
    for (let index = 0; index < 120; index++) fake.addPlaylist(`p${index}`, tracks(index % 3))

    const playlists = await client().listPlaylists()

    expect(playlists.size).toBe(120)
    expect(playlists.get('p119')).toEqual({ snapshotId: 'snapshot-1', total: 2 })
    expect(fake.count(/GET \/v1\/me\/playlists/)).toBe(3)
  })

  test('reads the total from the old field name on an app that still gets it', async () => {
    fake.legacy = true
    fake.addPlaylist('p1', tracks(4))

    expect((await client().listPlaylists()).get('p1')).toEqual({ snapshotId: 'snapshot-1', total: 4 })
  })
})

describe('getPlaylistItems', () => {
  test('returns every position of a long playlist in order', async () => {
    fake.addPlaylist('p1', tracks(250))

    const items = await client().getPlaylistItems('p1')

    expect(items.map((item) => item?.id)).toEqual(tracks(250).map((item) => item.id))
    expect(items[0]).toEqual({ id: 't0', name: 't0', albumName: 'Album', date: '2020-01-01' })
  })

  test('keeps a slot for an entry whose track is no longer available', async () => {
    fake.addPlaylist('p1', [track('a', '2020'), null, track('b', '2021')])

    const items = await client().getPlaylistItems('p1')

    expect(items.map((item) => item?.id ?? null)).toEqual(['a', null, 'b'])
  })

  test('falls back to the old endpoint and field name when the new one is not there', async () => {
    fake.legacy = true
    fake.addPlaylist('p1', tracks(3))

    const items = await client().getPlaylistItems('p1')

    expect(items.map((item) => item?.id)).toEqual(['t0', 't1', 't2'])
  })

  test('remembers which endpoint worked instead of probing again', async () => {
    fake.legacy = true
    fake.addPlaylist('p1', tracks(3))
    fake.addPlaylist('p2', tracks(3))
    const spotify = client()

    await spotify.getPlaylistItems('p1')
    await spotify.getPlaylistItems('p2')

    expect(fake.count(/GET \/v1\/playlists\/p2\/items/)).toBe(0)
  })

  test('reads again without the fields filter when the filter returns nothing usable', async () => {
    fake.fieldsBroken = true
    fake.addPlaylist('p1', tracks(3))

    const items = await client().getPlaylistItems('p1')

    expect(items.map((item) => item?.id)).toEqual(['t0', 't1', 't2'])
  })

  test('reports the playlist as missing when neither endpoint has it', async () => {
    const error = await client()
      .getPlaylistItems('nope')
      .catch((caught) => caught)

    expect(error).toBeInstanceOf(SpotifyError)
    expect(error.status).toBe(404)
  })
})

describe('getPlaylistTotal', () => {
  test('returns the number of items with a single small request', async () => {
    fake.addPlaylist('p1', tracks(250))

    expect(await client().getPlaylistTotal('p1')).toBe(250)
    expect(fake.requests).toHaveLength(1)
  })
})

describe('reorderPlaylist', () => {
  test('moves the range and returns the new snapshot', async () => {
    fake.addPlaylist('p1', tracks(5))

    const snapshot = await client().reorderPlaylist('p1', { rangeStart: 3, insertBefore: 0, rangeLength: 2 })

    expect(snapshot).toBe('snapshot-2')
    expect(fake.playlists.get('p1')?.tracks.map((item) => item?.id)).toEqual(['t3', 't4', 't0', 't1', 't2'])
  })

  test('does not repeat a reorder after a server error, because the first one may have been applied', async () => {
    fake.addPlaylist('p1', tracks(5))
    fake.failures.push({ method: 'PUT', path: /playlists\/p1/, status: 502 })

    const error = await client()
      .reorderPlaylist('p1', { rangeStart: 3, insertBefore: 0, rangeLength: 1 })
      .catch((caught) => caught)

    expect(error).toBeInstanceOf(SpotifyError)
    expect(error.status).toBe(502)
    expect(fake.count(/PUT \/v1\/playlists\/p1/)).toBe(1)
  })
})

describe('liked tracks', () => {
  test('returns all liked tracks in library order and reports progress', async () => {
    fake.liked = tracks(120)
    const progress: Array<[number, number]> = []

    const liked = await client().getLikedTracks((loaded, total) => progress.push([loaded, total]))

    expect(liked.map((item) => item.id)).toEqual(tracks(120).map((item) => item.id))
    expect(progress.at(-1)).toEqual([120, 120])
  })

  test('saving a track again moves it to the top', async () => {
    fake.liked = tracks(3)

    await client().saveTrack('t2')

    expect(fake.liked.map((item) => item.id)).toEqual(['t2', 't0', 't1'])
  })

  test('saves through the library endpoint once the old one is gone', async () => {
    fake.savedTracksRemoved = true
    fake.liked = tracks(3)
    const spotify = client()

    await spotify.saveTrack('t2')
    await spotify.saveTrack('t1')

    expect(fake.liked.map((item) => item.id)).toEqual(['t1', 't2', 't0'])
    expect(fake.count(/PUT \/v1\/me\/tracks/)).toBe(1)
  })
})

describe('failures', () => {
  test('waits for Retry-After and tries again when rate limited', async () => {
    fake.addPlaylist('p1', tracks(2))
    fake.failures.push({ method: 'GET', path: /me\/playlists/, status: 429, headers: { 'Retry-After': '0' } })

    expect((await client().listPlaylists()).size).toBe(1)
    expect(fake.count(/GET \/v1\/me\/playlists/)).toBe(2)
  })

  test('gives up at once when the daily quota is exhausted', async () => {
    fake.failures.push({
      method: 'GET',
      path: /me\/playlists/,
      status: 429,
      headers: { 'Retry-After': '0' },
      body: { error: { status: 429, message: 'Quota exceeded', reason: 'QUOTA_EXCEEDED' } },
    })

    const error = await client()
      .listPlaylists()
      .catch((caught) => caught)

    expect(error).toBeInstanceOf(SpotifyError)
    expect(fake.count(/GET \/v1\/me\/playlists/)).toBe(1)
  })

  test('retries a read after a server error', async () => {
    fake.addPlaylist('p1', tracks(2))
    fake.failures.push({ method: 'GET', path: /me\/playlists/, status: 503 })

    expect((await client().listPlaylists()).size).toBe(1)
  })

  test('renews an expired access token with the refresh token and carries on', async () => {
    fake.addPlaylist('p1', tracks(2))
    fake.validToken = 'renewed-token'

    const playlists = await client('expired-token', 'refresh-token').listPlaylists()

    expect(playlists.size).toBe(1)
    expect(fake.count(/POST \/accounts\/api\/token/)).toBe(1)
  })

  test('renews the token only once when several requests fail together', async () => {
    fake.addPlaylist('p1', tracks(2))
    fake.addPlaylist('p2', tracks(2))
    fake.validToken = 'renewed-token'
    const spotify = client('expired-token', 'refresh-token')

    await Promise.all([spotify.getPlaylistItems('p1'), spotify.getPlaylistItems('p2')])

    expect(fake.count(/POST \/accounts\/api\/token/)).toBe(1)
  })

  test('reports an expired session when there is no refresh token', async () => {
    const error = await client('expired-token')
      .listPlaylists()
      .catch((caught) => caught)

    expect(error).toBeInstanceOf(SpotifyError)
    expect(error.status).toBe(401)
  })

  test('does not carry the access token in the error it throws', async () => {
    const error = await client()
      .getPlaylistItems('nope')
      .catch((caught) => caught)

    expect(JSON.stringify(error)).not.toContain('valid-token')
    expect(String(error.stack)).not.toContain('valid-token')
  })
})

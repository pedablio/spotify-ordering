import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { openPlaylistDb, type SavedPlaylist } from '../services/playlists'
import { runStore } from '../services/RunStore'
import { spotifyConfig } from '../services/spotify'
import { likedConfig } from '../workers/LikedTracksWorker'
import { startRun } from '../workers/run'
import { type FakeSpotify, startFakeSpotify, track } from './fakeSpotify'

import type { RunEvent } from '../types/run'

let fake: FakeSpotify

beforeEach(() => {
  fake = startFakeSpotify()
  spotifyConfig.apiUrl = fake.apiUrl
  spotifyConfig.accountsUrl = fake.accountsUrl
  spotifyConfig.retryDelayMs = 1
  likedConfig.saveSpacingMs = 0
})

afterEach(() => {
  fake.stop()
})

const tokens = { token: 'valid-token', refresh: 'refresh-token' }

function database(playlists: Record<string, SavedPlaylist>) {
  const file = join(mkdtempSync(join(tmpdir(), 'spotify-ordering-')), 'playlists.json')
  writeFileSync(file, JSON.stringify(playlists))
  return openPlaylistDb(file)
}

async function run(playlists: Record<string, SavedPlaylist>, session = tokens) {
  const db = database(playlists)
  const started = startRun(session, db)
  if (started === 'busy') throw new Error('a run was already in progress')
  await started.finished
  const item = (id: string) => started.run.items.find((entry) => entry.id === id)
  return { db, run: started.run, item }
}

const unsorted = () => [track('old', '2019-01-01'), track('new', '2024-01-01'), track('mid', '2021-01-01')]
const order = (id: string) => fake.playlists.get(id)?.tracks.map((entry) => entry?.id)

describe('playlists', () => {
  test('sorts an out-of-order playlist newest release first and reports how many requests it took', async () => {
    fake.addPlaylist('p1', unsorted())

    const { item } = await run({ p1: { name: 'One', lastTotal: 3 } })

    expect(order('p1')).toEqual(['new', 'mid', 'old'])
    expect(item('p1')).toMatchObject({ name: 'One', status: 'changed', moved: 1, total: 3 })
  })

  test('remembers the snapshot of a playlist it sorted', async () => {
    fake.addPlaylist('p1', unsorted())

    const { db } = await run({ p1: { name: 'One', lastTotal: 2 } })

    expect(db.get('p1')).toEqual({ name: 'One', lastTotal: 3, snapshotId: 'snapshot-2' })
  })

  test('does not read a playlist whose snapshot and total are the ones it remembers', async () => {
    fake.addPlaylist('p1', unsorted())

    const { item } = await run({ p1: { name: 'One', lastTotal: 3, snapshotId: 'snapshot-1' } })

    expect(item('p1')).toMatchObject({ status: 'same' })
    expect(fake.count(/\/v1\/playlists\/p1/)).toBe(0)
  })

  test('sorts a playlist whose snapshot changed even though the total is the same', async () => {
    fake.addPlaylist('p1', unsorted())

    const { item } = await run({ p1: { name: 'One', lastTotal: 3, snapshotId: 'snapshot-0' } })

    expect(order('p1')).toEqual(['new', 'mid', 'old'])
    expect(item('p1')).toMatchObject({ status: 'changed' })
  })

  test('remembers the snapshot of a playlist that was already in order', async () => {
    fake.addPlaylist('p1', [track('new', '2024'), track('old', '2019')])

    const { db, item } = await run({ p1: { name: 'One', lastTotal: 1 } })

    expect(item('p1')).toMatchObject({ status: 'same', total: 2 })
    expect(db.get('p1')).toEqual({ name: 'One', lastTotal: 2, snapshotId: 'snapshot-1' })
    expect(fake.count(/PUT/)).toBe(0)
  })

  test('keeps an entry whose track is gone at the end instead of losing count of positions', async () => {
    fake.addPlaylist('p1', [track('old', '2019'), null, track('new', '2024')])

    await run({ p1: { name: 'One', lastTotal: 3 } })

    expect(order('p1')).toEqual(['new', 'old', undefined])
  })

  test('reports a playlist that fails without stopping the others', async () => {
    fake.addPlaylist('p1', unsorted())

    const { item } = await run({ gone: { name: 'Gone', lastTotal: 5 }, p1: { name: 'One', lastTotal: 3 } })

    expect(item('gone')?.status).toBe('error')
    expect(item('gone')?.message).toBeTruthy()
    expect(item('p1')?.status).toBe('changed')
  })

  test('compares totals, as it used to, when the list of playlists cannot be read', async () => {
    fake.addPlaylist('same-total', unsorted())
    fake.addPlaylist('new-total', unsorted())
    fake.failures.push({ method: 'GET', path: /me\/playlists/, status: 403 })

    const { item } = await run({
      'same-total': { name: 'Same', lastTotal: 3 },
      'new-total': { name: 'New', lastTotal: 2 },
    })

    expect(item('same-total')?.status).toBe('same')
    expect(order('same-total')).toEqual(['old', 'new', 'mid'])
    expect(item('new-total')?.status).toBe('changed')
    expect(order('new-total')).toEqual(['new', 'mid', 'old'])
  })

  test('reads the playlist again and finishes the job when a reorder request fails midway', async () => {
    fake.addPlaylist('p1', [track('a', '2019'), track('b', '2020'), track('c', '2021'), track('d', '2022')])
    fake.failures.push({ method: 'PUT', path: /playlists\/p1/, status: 502 })

    const { item } = await run({ p1: { name: 'One', lastTotal: 4 } })

    expect(order('p1')).toEqual(['d', 'c', 'b', 'a'])
    expect(item('p1')?.status).toBe('changed')
  })

  test('works on an app that is still served the old endpoints', async () => {
    fake.legacy = true
    fake.addPlaylist('p1', unsorted())

    const { item } = await run({ p1: { name: 'One', lastTotal: 3 } })

    expect(order('p1')).toEqual(['new', 'mid', 'old'])
    expect(item('p1')?.status).toBe('changed')
  })
})

describe('liked songs', () => {
  const likedOrder = () => fake.liked.map((entry) => entry.id)

  test('puts a newly liked older release in its place by saving again only what goes above it', async () => {
    fake.liked = [track('old', '2021'), track('d', '2024'), track('c', '2023'), track('b', '2020')]

    const { item } = await run({})

    expect(likedOrder()).toEqual(['d', 'c', 'old', 'b'])
    expect(item('liked')).toMatchObject({ status: 'changed', moved: 2, total: 4 })
  })

  test('leaves the library alone when it is already in order', async () => {
    fake.liked = [track('c', '2023'), track('b', '2020')]

    const { item } = await run({})

    expect(item('liked')).toMatchObject({ status: 'same', total: 2 })
    expect(fake.count(/PUT/)).toBe(0)
  })

  test('reports an error when saving again did not change the order', async () => {
    fake.liked = [track('b', '2020'), track('c', '2023')]
    fake.failures.push({ method: 'PUT', path: /me\/tracks/, status: 200, body: {} })

    const { item } = await run({})

    expect(item('liked')?.status).toBe('error')
  })
})

describe('a run', () => {
  test('lists liked songs first and then every saved playlist', async () => {
    fake.addPlaylist('p1', unsorted())

    const { run: finished } = await run({ p1: { name: 'One', lastTotal: 3 } })

    expect(finished.items.map((entry) => [entry.id, entry.name])).toEqual([
      ['liked', 'Músicas Curtidas'],
      ['p1', 'One'],
    ])
    expect(finished.status).toBe('completed')
  })

  test('tells subscribers about progress and about the end of the run', async () => {
    fake.addPlaylist('p1', unsorted())
    const events: RunEvent[] = []
    const unsubscribe = runStore.subscribe((event) => events.push(structuredClone(event)))

    const { run: finished } = await run({ p1: { name: 'One', lastTotal: 3 } })
    unsubscribe()

    const statuses = events.flatMap((event) =>
      event.type === 'item' && event.item.id === 'p1' ? event.item.status : [],
    )
    expect(statuses).toContain('checking')
    expect(statuses).toContain('reordering')
    expect(statuses.at(-1)).toBe('changed')
    expect(events.at(-1)).toMatchObject({ type: 'state', run: { id: finished.id, status: 'completed' } })
  })

  test('hands back the run in progress instead of starting a second one for the same session', async () => {
    fake.addPlaylist('p1', unsorted())
    const db = database({ p1: { name: 'One', lastTotal: 3 } })

    const first = startRun(tokens, db)
    const second = startRun(tokens, db)
    if (first === 'busy' || second === 'busy') throw new Error('unexpected busy')
    await first.finished

    expect(second.run.id).toBe(first.run.id)
    expect(fake.count(/GET \/v1\/me\/playlists/)).toBe(1)
  })

  test('refuses to start while a run from another session is in progress', async () => {
    const db = database({})

    const first = startRun(tokens, db)
    const second = startRun({ token: 'someone-else' }, db)
    if (first === 'busy') throw new Error('unexpected busy')
    await first.finished

    expect(second).toBe('busy')
  })

  test('starts a fresh run once the previous one has finished', async () => {
    const first = await run({})
    const second = await run({})

    expect(second.run.id).not.toBe(first.run.id)
  })
})

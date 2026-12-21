import lodash from 'lodash'

import type { TrackInfo } from '../types/track'

// Newest release first; same-day releases by album, then by track name.
const RELEASE_KEYS = ['date', 'albumName', 'name'] as const
const RELEASE_ORDERS = ['desc', 'asc', 'asc'] as const

/**
 * For each playlist position, the position its entry should move to. Entries without a track (removed or
 * unavailable) go to the end and keep their relative order.
 */
export function targetRanks(entries: ReadonlyArray<TrackInfo | null>): number[] {
  const indexed = entries.map((track, position) => ({ position, missing: track === null, ...track }))
  const sorted = lodash.orderBy(indexed, ['missing', ...RELEASE_KEYS], ['asc', ...RELEASE_ORDERS])

  const ranks = new Array<number>(entries.length)
  sorted.forEach((entry, rank) => {
    ranks[entry.position] = rank
  })
  return ranks
}

/**
 * Liked Songs is ordered by when each track was saved, and saving a track again moves it to the top. Given the
 * library as it is (most recently saved first), returns the tracks to save again, in the order to save them, so
 * the library ends up newest release first. Tracks at the bottom that already follow each other correctly are
 * left alone.
 */
export function likedTracksToResave<T extends TrackInfo>(library: readonly T[]): T[] {
  const sorted = lodash.orderBy(
    library.map((track, position) => ({ ...track, track, position })),
    [...RELEASE_KEYS],
    [...RELEASE_ORDERS],
  )

  let settledFrom = sorted.length
  let nextPosition = Number.POSITIVE_INFINITY
  while (settledFrom > 0 && sorted[settledFrom - 1].position < nextPosition) {
    nextPosition = sorted[settledFrom - 1].position
    settledFrom--
  }

  return sorted
    .slice(0, settledFrom)
    .reverse()
    .map((entry) => entry.track)
}

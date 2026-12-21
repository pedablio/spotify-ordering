import { runStore } from '../services/RunStore'
import { SpotifyError } from '../services/spotify'
import { describeError } from '../utils/errors'
import { mapLimit } from '../utils/pool'
import { planMoves } from '../utils/reorder'
import { targetRanks } from '../utils/sort'

import type { PlaylistDb, SavedPlaylist } from '../services/playlists'
import type { PlaylistSummary, SpotifyClient } from '../services/spotify'
import type { RunItem } from '../types/run'

const PLAYLIST_CONCURRENCY = 3
const MAX_ROUNDS = 4

export async function processPlaylists(runId: string, spotify: SpotifyClient, db: PlaylistDb): Promise<void> {
  // One or two requests tell which playlists changed since the last run, instead of one request per playlist.
  const listed = await spotify.listPlaylists().catch((error) => {
    console.warn(`Não foi possível listar as playlists (${describe(error)}); conferindo uma a uma pelo total.`)
    return null
  })

  await mapLimit(Object.entries(db.JSON()), PLAYLIST_CONCURRENCY, async ([id, saved]) => {
    const update = (patch: Partial<RunItem>) => runStore.update(runId, id, patch)

    try {
      const result = await processPlaylist(id, saved, listed?.get(id), spotify, update)
      if (result.snapshotId !== saved.snapshotId || result.total !== saved.lastTotal) {
        db.set(id, { ...saved, lastTotal: result.total, snapshotId: result.snapshotId })
      }

      update({
        status: result.moved > 0 ? 'changed' : 'same',
        total: result.total,
        moved: result.moved,
        progress: undefined,
      })
      if (result.moved > 0) console.log(`✔ ${saved.name}: reordenada em ${result.moved} movimento(s)`)
    } catch (error) {
      console.error(`✖ ${saved.name}: ${describe(error)}`)
      update({ status: 'error', message: describe(error), progress: undefined })
    }
  })
}

async function processPlaylist(
  id: string,
  saved: SavedPlaylist,
  listed: PlaylistSummary | undefined,
  spotify: SpotifyClient,
  update: (patch: Partial<RunItem>) => void,
): Promise<{ total: number; moved: number; snapshotId?: string }> {
  const unchanged = { total: saved.lastTotal, moved: 0, snapshotId: saved.snapshotId }

  if (listed) {
    // Same version and same size as when it was last found in order: nothing to read.
    if (saved.snapshotId && listed.snapshotId === saved.snapshotId && listed.total === saved.lastTotal) return unchanged
  } else {
    update({ status: 'checking' })
    if ((await spotify.getPlaylistTotal(id)) === saved.lastTotal) return unchanged
  }

  update({ status: 'checking' })
  let moved = 0
  let snapshotId = listed?.snapshotId
  let lastFullRound = Number.POSITIVE_INFINITY

  for (let round = 1; ; round++) {
    const entries = await spotify.getPlaylistItems(id)
    const moves = planMoves(targetRanks(entries))
    if (moves.length === 0) return { total: entries.length, moved, snapshotId }

    // Reading again after a round doubles as a check: a round that ran in full must leave less to do.
    if (round > MAX_ROUNDS || moves.length >= lastFullRound) {
      throw new Error('A ordem não se estabilizou; a playlist pode estar sendo alterada')
    }

    update({ status: 'reordering', total: entries.length, progress: { current: 0, total: moves.length } })
    lastFullRound = moves.length

    for (const [index, move] of moves.entries()) {
      try {
        snapshotId = (await spotify.reorderPlaylist(id, move)) ?? snapshotId
      } catch (error) {
        // The move may or may not have been applied: read the playlist again and plan from what is there.
        if (!isUncertain(error)) throw error
        lastFullRound = Number.POSITIVE_INFINITY
        break
      }
      moved++
      update({ progress: { current: index + 1, total: moves.length } })
    }
  }
}

function isUncertain(error: unknown): boolean {
  return error instanceof SpotifyError && (error.status === undefined || error.status >= 500)
}

const describe = (error: unknown) => describeError(error, 'Playlist não encontrada no Spotify')

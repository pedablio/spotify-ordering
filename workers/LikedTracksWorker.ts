import { runStore } from '../services/RunStore'
import { describeError } from '../utils/errors'
import { likedTracksToResave } from '../utils/sort'

import type { SpotifyClient } from '../services/spotify'
import type { RunItem } from '../types/run'

export const LIKED_ID = 'liked'

export const likedConfig = {
  // Liked Songs is ordered by the time each track was saved, so saves are spaced out to land in a definite order.
  saveSpacingMs: 2000,
}

export async function processLiked(runId: string, spotify: SpotifyClient): Promise<void> {
  const update = (patch: Partial<RunItem>) => runStore.update(runId, LIKED_ID, patch)

  try {
    update({ status: 'checking' })
    const library = await spotify.getLikedTracks((current, total) => update({ total, progress: { current, total } }))
    const pending = likedTracksToResave(library)

    if (pending.length === 0) {
      update({ status: 'same', total: library.length, moved: 0, progress: undefined })
      return
    }

    update({ status: 'reordering', total: library.length, progress: { current: 0, total: pending.length } })
    for (const [index, track] of pending.entries()) {
      await spotify.saveTrack(track.id)
      await Bun.sleep(likedConfig.saveSpacingMs)
      update({ progress: { current: index + 1, total: pending.length } })
    }

    const stillPending = likedTracksToResave(await spotify.getLikedTracks()).length
    if (stillPending > 0) {
      throw new Error(`Ainda há ${stillPending} música(s) fora de ordem depois de salvar de novo. Rode outra vez.`)
    }

    console.log(`✔ Músicas Curtidas: ${pending.length} música(s) salvas de novo`)
    update({ status: 'changed', total: library.length, moved: pending.length, progress: undefined })
  } catch (error) {
    console.error(`✖ Músicas Curtidas: ${describeError(error)}`)
    update({ status: 'error', message: describeError(error), progress: undefined })
  }
}

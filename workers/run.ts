import { playlistDb } from '../services/playlists'
import { runStore } from '../services/RunStore'
import { createSpotifyClient } from '../services/spotify'
import { LIKED_ID, processLiked } from './LikedTracksWorker'
import { processPlaylists } from './PlaylistsWorker'

import type { PlaylistDb } from '../services/playlists'
import type { Tokens } from '../services/spotify'
import type { Run, RunItem } from '../types/run'

interface StartedRun {
  run: Run
  finished: Promise<void>
}

let active: (StartedRun & { tokens: Tokens }) | null = null

/**
 * Starts checking Liked Songs and every saved playlist. While a run is in progress the same session gets that run
 * back, so reloading the page never starts a second one over the first; any other session is told it is busy.
 */
export function startRun(tokens: Tokens, db: PlaylistDb = playlistDb): StartedRun | 'busy' {
  if (active) {
    const sameSession =
      active.tokens.token === tokens.token || (!!tokens.refresh && active.tokens.refresh === tokens.refresh)
    return sameSession ? active : 'busy'
  }

  const items: RunItem[] = [
    { id: LIKED_ID, name: 'Músicas Curtidas', status: 'queued' },
    ...Object.entries(db.JSON()).map(
      ([id, saved]): RunItem => ({ id, name: saved.name, total: saved.lastTotal, status: 'queued' }),
    ),
  ]

  const run = runStore.create(items)
  const spotify = createSpotifyClient(tokens)
  const finished = Promise.allSettled([processPlaylists(run.id, spotify, db), processLiked(run.id, spotify)]).then(
    () => {
      active = null
      runStore.complete(run.id)
    },
  )

  active = { run, finished, tokens }
  return active
}

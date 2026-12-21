import JSONdb from 'simple-json-db'

export interface SavedPlaylist {
  name: string
  lastTotal: number
  /** Spotify's version id of the playlist when it was last found in order. */
  snapshotId?: string
}

export type PlaylistDb = JSONdb<SavedPlaylist>

export function openPlaylistDb(file: string): PlaylistDb {
  // The package types `jsonSpaces` as a boolean, but it is passed straight to JSON.stringify.
  return new JSONdb<SavedPlaylist>(file, { jsonSpaces: 2 as unknown as boolean })
}

export const playlistDb = openPlaylistDb(process.env.PLAYLISTS_FILE ?? './playlists.json')

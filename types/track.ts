/** The part of a Spotify track object this app reads. */
export interface SpotifyTrack {
  id: string
  name: string
  album?: { name: string; release_date: string }
}

/** What the app keeps about a track: enough to sort it. */
export interface TrackInfo {
  id: string
  name: string
  albumName: string
  date: string
}

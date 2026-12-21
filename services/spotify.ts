import axios, { type AxiosRequestConfig } from 'axios'

import { mapLimit } from '../utils/pool'

import type { SpotifyTrack, TrackInfo } from '../types/track'
import type { Move } from '../utils/reorder'

export const spotifyConfig = {
  apiUrl: 'https://api.spotify.com/v1',
  accountsUrl: 'https://accounts.spotify.com',
  /** First wait before repeating a request that failed on the server side; doubles on each attempt. */
  retryDelayMs: 500,
}

export interface Tokens {
  token: string
  refresh?: string
}

export interface PlaylistSummary {
  snapshotId: string
  total: number
}

export class SpotifyError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = 'SpotifyError'
  }
}

export type SpotifyClient = ReturnType<typeof createSpotifyClient>

export function createSpotifyClient(tokens: Tokens) {
  return new Client({ ...tokens })
}

const PAGE_CONCURRENCY = 4
const PLAYLIST_PAGE_SIZE = 100
const LIBRARY_PAGE_SIZE = 50
const MAX_RATE_LIMIT_RETRIES = 5
const MAX_RETRY_AFTER_SECONDS = 120
const MAX_SERVER_ERROR_RETRIES = 3

// Statuses Spotify answers with when an endpoint is not offered to the app at all.
const ENDPOINT_UNAVAILABLE = new Set([403, 404, 405, 410])

const TRACK_FIELDS = 'id,name,album(name,release_date)'
// Both names are requested: `item` is the current one, `track` is what older apps still receive.
const ITEM_FIELDS = `total,items(item(${TRACK_FIELDS}),track(${TRACK_FIELDS}))`

type ItemsPath = 'items' | 'tracks'
type SaveEndpoint = 'tracks' | 'library'

interface PlaylistEntry {
  item?: SpotifyTrack | null
  track?: SpotifyTrack | null
}

interface Page<T> {
  total: number
  items: T[]
}

interface ListedPlaylist {
  id: string
  snapshot_id: string
  items?: { total: number }
  tracks?: { total: number }
}

class Client {
  // Since February 2026 playlist contents live under /items; apps created before may still be served /tracks.
  private itemsPath: ItemsPath = 'items'
  // Saving a liked track again is only known to move it to the top through the original endpoint, so that one
  // is tried first and its replacement is used once it is gone.
  private saveEndpoint: SaveEndpoint = 'tracks'
  private useFields = true
  private pausedUntil = 0
  private renewing?: Promise<void>

  constructor(private readonly tokens: Tokens) {}

  async listPlaylists(): Promise<Map<string, PlaylistSummary>> {
    const pages = await this.allPages(LIBRARY_PAGE_SIZE, (offset) =>
      this.request<Page<ListedPlaylist | null>>({ url: '/me/playlists', params: { limit: LIBRARY_PAGE_SIZE, offset } }),
    )

    const playlists = new Map<string, PlaylistSummary>()
    for (const playlist of pages.flatMap((page) => page.items)) {
      if (!playlist) continue
      playlists.set(playlist.id, {
        snapshotId: playlist.snapshot_id,
        total: playlist.items?.total ?? playlist.tracks?.total ?? 0,
      })
    }
    return playlists
  }

  /** Every entry of the playlist in order; `null` marks an entry whose track is gone, so positions stay exact. */
  async getPlaylistItems(id: string): Promise<Array<TrackInfo | null>> {
    const pages = await this.allPages(PLAYLIST_PAGE_SIZE, (offset) => this.playlistPage(id, offset))
    const entries = pages.flatMap((page) => page.items)

    if (entries.length !== pages[0].total) {
      throw new SpotifyError('A playlist mudou enquanto era lida')
    }
    return entries
  }

  async getPlaylistTotal(id: string): Promise<number> {
    const page = await this.onItemsPath((path) =>
      this.request<{ total: number }>({ url: `/playlists/${id}/${path}`, params: { fields: 'total', limit: 1 } }),
    )
    return page.total
  }

  /** Moves a range of the playlist and returns the playlist's new snapshot id. */
  async reorderPlaylist(id: string, move: Move): Promise<string | undefined> {
    const body = { range_start: move.rangeStart, insert_before: move.insertBefore, range_length: move.rangeLength }
    const result = await this.onItemsPath((path) =>
      // Never repeated blindly: after a failure there is no telling whether the move was applied.
      this.request<{ snapshot_id?: string }>(
        { method: 'PUT', url: `/playlists/${id}/${path}`, data: body },
        { repeatable: false },
      ),
    )
    return result.snapshot_id
  }

  /** Liked Songs, most recently saved first. */
  async getLikedTracks(onProgress?: (loaded: number, total: number) => void): Promise<TrackInfo[]> {
    let loaded = 0
    const pages = await this.allPages(LIBRARY_PAGE_SIZE, async (offset) => {
      const page = await this.request<Page<{ track: SpotifyTrack | null }>>({
        url: '/me/tracks',
        params: { limit: LIBRARY_PAGE_SIZE, offset },
      })
      loaded += page.items.length
      onProgress?.(loaded, page.total)
      return page
    })

    return pages.flatMap((page) => page.items.flatMap((saved) => toTrackInfo(saved.track) ?? []))
  }

  async saveTrack(id: string): Promise<void> {
    await this.withFallback<SaveEndpoint, unknown>(
      this.saveEndpoint,
      this.saveEndpoint === 'tracks' ? 'library' : 'tracks',
      (endpoint) =>
        endpoint === 'tracks'
          ? this.request({ method: 'PUT', url: '/me/tracks', data: { ids: [id] } })
          : this.request({ method: 'PUT', url: '/me/library', params: { uris: `spotify:track:${id}` } }),
      (endpoint) => {
        this.saveEndpoint = endpoint
      },
    )
  }

  private async playlistPage(id: string, offset: number): Promise<Page<TrackInfo | null>> {
    const read = (fields: boolean) =>
      this.onItemsPath((path) =>
        this.request<Page<PlaylistEntry>>({
          url: `/playlists/${id}/${path}`,
          params: { limit: PLAYLIST_PAGE_SIZE, offset, ...(fields ? { fields: ITEM_FIELDS } : {}) },
        }),
      )
    const parse = (page: Page<PlaylistEntry>) => ({
      total: page.total,
      items: page.items.map((entry) => toTrackInfo(entry.item ?? entry.track)),
    })

    if (this.useFields) {
      const filtered = await read(true).catch((error) => {
        if (error instanceof SpotifyError && error.status === 400) return null
        throw error
      })
      const usable = filtered?.items.some((entry) => entry.item || entry.track) || filtered?.items.length === 0
      if (filtered && usable) return parse(filtered)

      // The filter was rejected or stripped every track: read whole objects from here on.
      this.useFields = false
    }

    return parse(await read(false))
  }

  private onItemsPath<T>(call: (path: ItemsPath) => Promise<T>): Promise<T> {
    return this.withFallback(this.itemsPath, this.itemsPath === 'items' ? 'tracks' : 'items', call, (path) => {
      this.itemsPath = path
    })
  }

  /** Tries the preferred endpoint and, if the app is not offered it, the other one, remembering which worked. */
  private async withFallback<Choice, T>(
    preferred: Choice,
    other: Choice,
    call: (choice: Choice) => Promise<T>,
    remember: (choice: Choice) => void,
  ): Promise<T> {
    try {
      return await call(preferred)
    } catch (error) {
      if (!(error instanceof SpotifyError) || !ENDPOINT_UNAVAILABLE.has(error.status ?? 0)) throw error

      let result: T
      try {
        result = await call(other)
      } catch {
        throw error
      }
      remember(other)
      return result
    }
  }

  /** Reads the first page to learn the total, then the remaining pages a few at a time. */
  private async allPages<T>(pageSize: number, read: (offset: number) => Promise<Page<T>>): Promise<Array<Page<T>>> {
    const first = await read(0)
    const offsets: number[] = []
    for (let offset = pageSize; offset < first.total; offset += pageSize) offsets.push(offset)

    return [first, ...(await mapLimit(offsets, PAGE_CONCURRENCY, read))]
  }

  private async request<T>(config: AxiosRequestConfig, { repeatable = true } = {}): Promise<T> {
    let renewed = false
    let rateLimited = 0
    let serverErrors = 0

    for (;;) {
      await Bun.sleep(Math.max(0, this.pausedUntil - Date.now()))
      const token = this.tokens.token

      try {
        const response = await axios.request<T>({
          baseURL: spotifyConfig.apiUrl,
          ...config,
          headers: { Authorization: `Bearer ${token}` },
        })
        return response.data
      } catch (error) {
        const response = axios.isAxiosError(error) ? error.response : undefined
        const status = response?.status

        if (status === 401 && !renewed && this.tokens.refresh) {
          await this.renewToken(token)
          renewed = true
          continue
        }

        if (status === 429) {
          const wait = retryAfterSeconds(response?.headers['retry-after'])
          const quotaExhausted = response?.data?.error?.reason === 'QUOTA_EXCEEDED'
          if (!quotaExhausted && rateLimited < MAX_RATE_LIMIT_RETRIES && wait <= MAX_RETRY_AFTER_SECONDS) {
            rateLimited++
            // Shared by every request of this client, so parallel requests back off together.
            this.pausedUntil = Math.max(this.pausedUntil, Date.now() + wait * 1000)
            continue
          }
        } else if (repeatable && (status === undefined || status >= 500) && serverErrors < MAX_SERVER_ERROR_RETRIES) {
          await Bun.sleep(spotifyConfig.retryDelayMs * 2 ** serverErrors++)
          continue
        }

        throw toSpotifyError(error)
      }
    }
  }

  private renewToken(staleToken: string): Promise<void> {
    // Another request may have renewed it while this one was in flight.
    if (this.tokens.token !== staleToken) return Promise.resolve()

    this.renewing ??= this.requestNewToken().finally(() => {
      this.renewing = undefined
    })
    return this.renewing
  }

  private async requestNewToken(): Promise<void> {
    try {
      const { data } = await axios.post<{ access_token: string; refresh_token?: string }>(
        `${spotifyConfig.accountsUrl}/api/token`,
        new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.tokens.refresh ?? '' }),
        { auth: { username: process.env.CLIENT_ID ?? '', password: process.env.CLIENT_SECRET ?? '' } },
      )
      this.tokens.token = data.access_token
      this.tokens.refresh = data.refresh_token ?? this.tokens.refresh
    } catch {
      throw new SpotifyError('Não foi possível renovar o acesso ao Spotify', 401)
    }
  }
}

function toTrackInfo(track: SpotifyTrack | null | undefined): TrackInfo | null {
  // Episodes have no album and cannot be placed by release date, so they count as entries without a track.
  if (!track?.album) return null
  return { id: track.id, name: track.name, albumName: track.album.name, date: track.album.release_date }
}

function retryAfterSeconds(header: unknown): number {
  const seconds = Number(header ?? Number.NaN)
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : 1
}

/** Keeps only the status and Spotify's message: the original error carries the request, access token included. */
function toSpotifyError(error: unknown): SpotifyError {
  if (error instanceof SpotifyError) return error
  if (!axios.isAxiosError(error)) return new SpotifyError(error instanceof Error ? error.message : String(error))

  const body = error.response?.data as { error?: { message?: string } | string; error_description?: string } | undefined
  const detail = typeof body?.error === 'object' ? body.error.message : body?.error_description
  return new SpotifyError(detail ?? error.message, error.response?.status)
}

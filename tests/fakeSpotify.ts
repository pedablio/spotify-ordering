// A small in-memory stand-in for the Spotify Web API, used only by the tests.

export interface FakeTrack {
  id: string
  name: string
  album: { name: string; release_date: string }
}

interface FakePlaylist {
  tracks: Array<FakeTrack | null>
  snapshot: number
}

interface Failure {
  method: string
  path: RegExp
  status: number
  headers?: Record<string, string>
  body?: unknown
}

export interface FakeSpotify {
  apiUrl: string
  accountsUrl: string
  playlists: Map<string, FakePlaylist>
  liked: FakeTrack[]
  /** Every request received, as `METHOD /path?query`. */
  requests: string[]
  /** The only access token the API accepts; the token endpoint hands it out. */
  validToken: string
  /** Each entry makes the next matching request fail once. */
  failures: Failure[]
  /** Behave like an app that still only has the pre-2026 endpoints and field names. */
  legacy: boolean
  /** Answer playlist reads that carry a `fields` filter with empty entries. */
  fieldsBroken: boolean
  /** Answer the old save-tracks endpoint with 404. */
  savedTracksRemoved: boolean
  /** Wait this long before answering, to watch progress in a demo. */
  delayMs: number
  addPlaylist(id: string, tracks: Array<FakeTrack | null>): void
  count(pattern: RegExp): number
  stop(): void
}

export function track(id: string, date: string, albumName = 'Album', name = id): FakeTrack {
  return { id, name, album: { name: albumName, release_date: date } }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

const notFound = () => json({ error: { status: 404, message: 'Not found' } }, 404)

export function startFakeSpotify(): FakeSpotify {
  const fake: FakeSpotify = {
    apiUrl: '',
    accountsUrl: '',
    playlists: new Map(),
    liked: [],
    requests: [],
    validToken: 'valid-token',
    failures: [],
    legacy: false,
    fieldsBroken: false,
    savedTracksRemoved: false,
    delayMs: 0,
    addPlaylist(id, tracks) {
      fake.playlists.set(id, { tracks: [...tracks], snapshot: 1 })
    },
    count(pattern) {
      return fake.requests.filter((request) => pattern.test(request)).length
    },
    stop() {
      server.stop(true)
    },
  }

  const page = <T>(url: URL, all: T[], fallbackLimit: number) => {
    const limit = Number(url.searchParams.get('limit') ?? fallbackLimit)
    const offset = Number(url.searchParams.get('offset') ?? 0)
    return all.slice(offset, offset + limit)
  }

  const moveToTop = (ids: string[]) => {
    for (const id of ids) {
      const index = fake.liked.findIndex((saved) => saved.id === id)
      if (index < 0) continue
      fake.liked.unshift(...fake.liked.splice(index, 1))
    }
  }

  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const { pathname } = url
      fake.requests.push(`${request.method} ${pathname}${url.search}`)
      if (fake.delayMs > 0) await Bun.sleep(fake.delayMs)

      if (pathname === '/accounts/api/token') {
        return json({ access_token: fake.validToken, expires_in: 3600 })
      }

      const failureIndex = fake.failures.findIndex(
        (failure) => failure.method === request.method && failure.path.test(pathname),
      )
      if (failureIndex >= 0) {
        const [failure] = fake.failures.splice(failureIndex, 1)
        return json(
          failure.body ?? { error: { status: failure.status, message: 'Injected failure' } },
          failure.status,
          {
            ...failure.headers,
          },
        )
      }

      if (request.headers.get('Authorization') !== `Bearer ${fake.validToken}`) {
        return json({ error: { status: 401, message: 'The access token expired' } }, 401)
      }

      if (request.method === 'GET' && pathname === '/v1/me/playlists') {
        const all = [...fake.playlists.entries()]
        const items = page(url, all, 20).map(([id, playlist]) => ({
          id,
          snapshot_id: `snapshot-${playlist.snapshot}`,
          [fake.legacy ? 'tracks' : 'items']: { total: playlist.tracks.length },
        }))
        return json({ total: all.length, items })
      }

      const playlistMatch = pathname.match(/^\/v1\/playlists\/([^/]+)\/(items|tracks)$/)
      if (playlistMatch) {
        const [, id, flavor] = playlistMatch
        const playlist = fake.playlists.get(id)
        if (!playlist || (fake.legacy && flavor === 'items')) return notFound()

        if (request.method === 'GET') {
          const key = fake.legacy ? 'track' : 'item'
          const entries = page(url, playlist.tracks, 100)
          const items =
            fake.fieldsBroken && url.searchParams.has('fields')
              ? entries.map(() => ({}))
              : entries.map((entry) => ({ [key]: entry }))
          return json({ total: playlist.tracks.length, items })
        }

        if (request.method === 'PUT') {
          const body = (await request.json()) as { range_start: number; insert_before: number; range_length?: number }
          const length = body.range_length ?? 1
          // Spotify's contract: insert_before is an index in the list as it was before the range was taken out.
          const range = playlist.tracks.splice(body.range_start, length)
          const insertAt = body.insert_before > body.range_start ? body.insert_before - length : body.insert_before
          playlist.tracks.splice(insertAt, 0, ...range)
          playlist.snapshot++
          return json({ snapshot_id: `snapshot-${playlist.snapshot}` })
        }
      }

      if (request.method === 'GET' && pathname === '/v1/me/tracks') {
        const items = page(url, fake.liked, 20).map((saved) => ({ added_at: '2026-01-01T00:00:00Z', track: saved }))
        return json({ total: fake.liked.length, items })
      }

      if (request.method === 'PUT' && pathname === '/v1/me/tracks') {
        if (fake.savedTracksRemoved) return notFound()
        const body = (await request.json()) as { ids: string[] }
        moveToTop(body.ids)
        return json({})
      }

      if (request.method === 'PUT' && pathname === '/v1/me/library') {
        const uris = (url.searchParams.get('uris') ?? '').split(',')
        moveToTop(uris.map((uri) => uri.replace('spotify:track:', '')))
        return json({})
      }

      return notFound()
    },
  })

  fake.apiUrl = `http://127.0.0.1:${server.port}/v1`
  fake.accountsUrl = `http://127.0.0.1:${server.port}/accounts`
  return fake
}

import { SpotifyError } from '../services/spotify'

/** A message fit to show on the page for anything a worker can throw. */
export function describeError(error: unknown, notFound = 'Não encontrado no Spotify'): string {
  if (error instanceof SpotifyError) {
    if (error.status === 401) return 'Sessão expirada. Entre de novo.'
    if (error.status === 404) return notFound
    if (error.status === 429) return 'O Spotify limitou as requisições. Tente mais tarde.'
    return error.status ? `Spotify respondeu ${error.status}: ${error.message}` : error.message
  }
  return error instanceof Error ? error.message : String(error)
}

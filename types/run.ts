export type ItemStatus = 'queued' | 'checking' | 'reordering' | 'same' | 'changed' | 'error'

/** One row of a run: Liked Songs or a playlist. */
export interface RunItem {
  id: string
  name: string
  /** Number of tracks, once known. */
  total?: number
  status: ItemStatus
  /** How far the current step is, while checking or reordering. */
  progress?: { current: number; total: number }
  /** Requests it took to put the item in order. */
  moved?: number
  message?: string
}

export interface Run {
  id: string
  status: 'running' | 'completed'
  startedAt: number
  endedAt?: number
  items: RunItem[]
}

export type RunEvent = { type: 'state'; run: Run } | { type: 'item'; runId: string; item: RunItem }

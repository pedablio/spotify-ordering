import type { Run, RunEvent, RunItem } from '../types/run'

type Listener = (event: RunEvent) => void

/** Holds the latest run and tells subscribers about every change to it. */
class RunStore {
  private run: Run | null = null
  private readonly listeners = new Set<Listener>()

  create(items: RunItem[]): Run {
    this.run = { id: crypto.randomUUID(), status: 'running', startedAt: Date.now(), items }
    this.emit({ type: 'state', run: this.run })
    return this.run
  }

  get(runId: string): Run | undefined {
    return this.run?.id === runId ? this.run : undefined
  }

  update(runId: string, itemId: string, patch: Partial<Omit<RunItem, 'id'>>): void {
    const item = this.get(runId)?.items.find((entry) => entry.id === itemId)
    if (!item) return

    Object.assign(item, patch)
    this.emit({ type: 'item', runId, item })
  }

  complete(runId: string): void {
    const run = this.get(runId)
    if (!run) return

    run.status = 'completed'
    run.endedAt = Date.now()
    this.emit({ type: 'state', run })
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(event: RunEvent): void {
    for (const listener of this.listeners) listener(event)
  }
}

export const runStore = new RunStore()

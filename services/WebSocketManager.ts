// Elysia hands each handler a new wrapper object for the same socket, so connections are tracked by `ws.id`.
interface WebSocketLike {
  id: string
  send(data: string): unknown
}

/** The open page connections, grouped by the run each one is watching. */
class WebSocketManager {
  private readonly connections = new Map<string, Map<string, WebSocketLike>>()

  register(runId: string, ws: WebSocketLike): void {
    const watchers = this.connections.get(runId) ?? new Map<string, WebSocketLike>()
    watchers.set(ws.id, ws)
    this.connections.set(runId, watchers)
  }

  unregister(runId: string, ws: WebSocketLike): void {
    const watchers = this.connections.get(runId)
    if (!watchers) return

    watchers.delete(ws.id)
    if (watchers.size === 0) this.connections.delete(runId)
  }

  broadcast(runId: string, message: unknown): void {
    const watchers = this.connections.get(runId)
    if (!watchers) return

    const serialized = JSON.stringify(message)
    for (const ws of watchers.values()) {
      try {
        ws.send(serialized)
      } catch (error) {
        console.error(`Falha ao enviar para o WebSocket da execução ${runId}:`, error)
        watchers.delete(ws.id)
      }
    }
  }

  count(runId: string): number {
    return this.connections.get(runId)?.size ?? 0
  }
}

export const wsManager = new WebSocketManager()

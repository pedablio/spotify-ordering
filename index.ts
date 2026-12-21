import path from 'node:path'
import axios from 'axios'
import { Elysia } from 'elysia'

import { runStore } from './services/RunStore'
import { spotifyConfig } from './services/spotify'
import { wsManager } from './services/WebSocketManager'
import { startRun } from './workers/run'

const port = Number(process.env.PORT ?? 4354)
// Address Spotify sends the login back to; `${APP_URI}/callback` has to be registered in the app's Redirect URIs.
// Spotify only accepts plain HTTP on the loopback IP, so this is 127.0.0.1 and never `localhost`.
const appUri = process.env.APP_URI ?? `http://127.0.0.1:${port}`
// playlist-read-private lets one request list every playlist with its version, to tell which ones changed.
const scopes = 'playlist-modify-public,playlist-read-private,user-library-read,user-library-modify'

// Every change to the run goes to the pages watching it.
runStore.subscribe((event) => wsManager.broadcast(event.type === 'state' ? event.run.id : event.runId, event))

new Elysia()
  .get('/', ({ redirect }) => {
    const loginUrl = `${spotifyConfig.accountsUrl}/authorize`
    const state = (Math.random() + 1).toString(36).substring(2)
    const clientId = process.env.CLIENT_ID
    const redirectUri = `${appUri}/callback`
    const queryUrl = `?response_type=code&client_id=${clientId}&scope=${scopes}&redirect_uri=${redirectUri}&state=${state}`

    return redirect(`${loginUrl}${queryUrl}`)
  })
  .get('/callback', async ({ redirect, query }) => {
    const code = query.code || null
    const state = query.state || null

    if (state === null) {
      return { error: true }
    }

    try {
      const { data } = await axios.post(
        `${spotifyConfig.accountsUrl}/api/token`,
        `code=${code}&redirect_uri=${appUri}/callback&grant_type=authorization_code`,
        { auth: { username: process.env.CLIENT_ID!, password: process.env.CLIENT_SECRET! } },
      )

      return redirect(`${appUri}/app?token=${data.access_token}&refresh=${data.refresh_token}`)
    } catch (error) {
      // Only the message: the error object itself carries the client secret in its request.
      const message = axios.isAxiosError(error)
        ? (error.response?.data?.error_description ?? error.message)
        : String(error)
      return { error: true, message }
    }
  })
  .get('/app', () => Bun.file(path.resolve('./app.html')))
  .post('/run', ({ query }) => {
    const { token, refresh } = query
    if (!token) {
      return { error: true, message: 'Sessão não encontrada. Entre de novo.' }
    }

    const started = startRun({ token, refresh })
    if (started === 'busy') {
      return { error: true, message: 'Já existe uma execução em andamento em outra sessão.' }
    }

    return { runId: started.run.id }
  })
  .get('/runs/:runId', ({ params }) => {
    return runStore.get(params.runId) ?? { error: true, message: 'Execução não encontrada' }
  })
  .ws('/ws/:runId', {
    open(ws) {
      const run = runStore.get(ws.data.params.runId)
      if (!run) {
        ws.send(JSON.stringify({ type: 'error', message: 'Execução não encontrada' }))
        ws.close()
        return
      }

      wsManager.register(run.id, ws)
      ws.send(JSON.stringify({ type: 'state', run }))
    },
    close(ws) {
      wsManager.unregister(ws.data.params.runId, ws)
    },
  })
  .listen({ port, idleTimeout: 255 }, () => {
    console.log(`\n🚀 Servidor rodando. Abra ${appUri} para entrar\n`)
  })

import { join } from 'node:path'
import { openDatabase } from '../shared/database.ts'
import { StudioHttp } from './http.ts'
import { Personal } from './personal.ts'
import { studioRoutes } from './routes.ts'
import { Social } from './social.ts'

export type StudioOptions = {
  home: string
  webRoot: string
  relay: string
  env?: NodeJS.ProcessEnv
}

export function createStudio({ home, webRoot, relay, env = process.env }: StudioOptions) {
  const http = new StudioHttp(webRoot)
  const db = openDatabase(join(home, 'studio.sqlite'))
  const notify = () => http.notify()
  try {
    const personal = new Personal(db, home, env, notify)
    const social = new Social({ db, relay, notify, respond: (message, signal) => personal.respond(message, signal) })
    const server = http.create(studioRoutes(personal, social))
    let closing: Promise<void> | undefined
    const close = () => closing ??= (async () => {
      http.close()
      const stopped = new Promise<void>(resolve => {
        if (!server.listening) resolve()
        else server.close(() => resolve())
      })
      const results = await Promise.allSettled([stopped, social.close(), personal.close()])
      db.close()
      for (const result of results) if (result.status === 'rejected') throw result.reason
    })()
    return { server, close }
  } catch (error) {
    db.close()
    throw error
  }
}

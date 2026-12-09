import { webhook, type WebhookOptions } from './webhook.js'
import express from 'express'
import type { Readiness } from '@trace/shared/status'

export function makeProbe(check: () => Promise<unknown>, timeoutMs = 2500) {
  let pending: Promise<'up' | 'down'> | undefined
  return async (): Promise<'up' | 'down'> => {
    // Share an outstanding command across polls, including after a probe deadline.
    pending ??= Promise.resolve().then(check).then(() => 'up' as const, () => 'down' as const)
      .finally(() => { pending = undefined })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([pending, new Promise<'down'>((resolve) => {
        timer = setTimeout(() => resolve('down'), timeoutMs)
      })])
    } finally {
      clearTimeout(timer)
    }
  }
}

export function createApp(deps: { postgres: () => Promise<unknown>, redis: () => Promise<unknown>, github?: WebhookOptions }) {
  const app = express()
  const postgres = makeProbe(deps.postgres)
  const redis = makeProbe(deps.redis)
  app.disable('x-powered-by')
  if (deps.github) app.use('/webhooks/github', webhook(deps.github))
  app.get('/health', (_req, res) => res.set('Cache-Control', 'no-store').json({ status: 'ok' }))
  app.get('/ready', async (_req, res) => {
    const [pgState, redisState] = await Promise.all([postgres(), redis()])
    const ready = pgState === 'up' && redisState === 'up'
    const result: Readiness = {
      status: ready ? 'ready' : 'unavailable',
      checks: { postgres: pgState, redis: redisState },
    }
    res.status(ready ? 200 : 503).set('Cache-Control', 'no-store').json(result)
  })
  return app
}

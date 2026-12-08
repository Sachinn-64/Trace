import { expect, it } from 'vitest'
import { readConfig, webConfig } from '@trace/shared/config'
import { readinessSchema } from '@trace/shared/status'

const { TRACE_API_URL } = readConfig(webConfig)
it('serves liveness and a migrated database and Redis readiness report', async () => {
  const live = await fetch(new URL('/health', TRACE_API_URL))
  expect(live.status).toBe(200)
  expect(await live.json()).toEqual({ status: 'ok' })
  const ready = await fetch(new URL('/ready', TRACE_API_URL))
  expect(ready.status).toBe(200)
  expect(readinessSchema.parse(await ready.json())).toEqual({
    status: 'ready', checks: { postgres: 'up', redis: 'up' },
  })
})
it('renders the live status page through Next.js', async () => {
  const page = await fetch(process.env.TEST_WEB_URL ?? 'http://127.0.0.1:3000', {
    signal: AbortSignal.timeout(40000),
  })
  expect(page.status).toBe(200)
  const body = await page.text()
  expect(body).toContain('All checks passing')
  expect(body).toContain('PostgreSQL')
})

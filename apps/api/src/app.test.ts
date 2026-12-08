import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, makeProbe } from './app.js'

const servers: ReturnType<ReturnType<typeof createApp>['listen']>[] = []
async function serve(redis: () => Promise<unknown>) {
  const server = createApp({ postgres: async () => 1, redis }).listen(0, '127.0.0.1')
  servers.push(server)
  await once(server, 'listening')
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
})
it('reports both dependencies ready', async () => {
  const url = await serve(async () => 'PONG')
  const res = await fetch(url + '/ready')
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ status: 'ready', checks: { postgres: 'up', redis: 'up' } })
})
it('keeps liveness independent and withholds dependency error details', async () => {
  const url = await serve(async () => { throw new Error('sensitive content') })
  expect((await fetch(url + '/health')).status).toBe(200)
  const res = await fetch(url + '/ready')
  expect(res.status).toBe(503)
  expect(await res.json()).toEqual({ status: 'unavailable', checks: { postgres: 'up', redis: 'down' } })
})
it('bounds a hung probe and shares the outstanding operation', async () => {
  const check = vi.fn(() => new Promise<void>(() => {}))
  const probe = makeProbe(check, 5)
  expect(await Promise.all([probe(), probe()])).toEqual(['down', 'down'])
  expect(check).toHaveBeenCalledTimes(1)
})

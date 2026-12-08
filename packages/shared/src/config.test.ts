import { describe, expect, it } from 'vitest'
import { apiConfig, readConfig, webConfig, workerConfig } from './config.js'
import { redisOptions } from './queue.js'

const local = { DATABASE_URL: 'postgresql://localhost/db', REDIS_URL: 'redis://localhost' }
describe('configuration boundaries', () => {
  it('validates service settings independently', () => {
    expect(readConfig(apiConfig, local).API_PORT).toBe(4000)
    expect(readConfig(workerConfig, { ...local, WORKER_CONCURRENCY: '4' }).WORKER_CONCURRENCY).toBe(4)
    expect(readConfig(webConfig, {}).TRACE_API_URL).toMatch(/^http:/)
  })
  it.each([{ API_PORT: '65536' }, { REDIS_URL: 'https://redis' }, { REDIS_URL: 'redis://localhost/cache' }])(
    'rejects invalid ports, protocols and database selectors', (setting) => {
      expect(() => readConfig(apiConfig, { ...local, ...setting })).toThrow('Invalid environment variables')
    })
  it('omits configuration values from errors', () => {
    expect(() => readConfig(apiConfig, { ...local, DATABASE_URL: 'private-value' }))
      .toThrow(/^Invalid environment variables: DATABASE_URL$/)
  })
  it('preserves TLS, credentials and database index with worker retry semantics', () => {
    expect(redisOptions('rediss://trace:a%2Fb@localhost:6380/2', 'worker')).toMatchObject({
      tls: {}, username: 'trace', password: 'a/b', db: 2, maxRetriesPerRequest: null, port: 6380,
    })
  })
})

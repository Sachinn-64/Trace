import { Redis } from 'ioredis'
import { checkDatabase, openDatabase } from '@trace/database'
import { apiConfig, readConfig } from '@trace/shared/config'
import { redisOptions } from '@trace/shared/queue'
import { createLogger, onShutdown } from '@trace/shared/runtime'
import { createApp } from './app.js'

const env = readConfig(apiConfig)
const log = createLogger('api', env.LOG_LEVEL)
const db = openDatabase(env.DATABASE_URL)
const redis = new Redis(redisOptions(env.REDIS_URL, 'probe'))
redis.on('error', () => log.warn('redis.connection_error'))
const app = createApp({ postgres: () => checkDatabase(db), redis: () => redis.ping() })
const server = app.listen(env.API_PORT, env.API_HOST, () => {
  log.info({ port: env.API_PORT }, 'api.listening')
})
server.on('error', async () => {
  log.error('api.listen_failed')
  redis.disconnect()
  await db.$disconnect()
  process.exitCode = 1
})
onShutdown(log, async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()))
  redis.disconnect()
  await db.$disconnect()
})

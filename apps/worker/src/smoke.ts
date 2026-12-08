import { openDatabase } from '@trace/database'
import { readConfig, workerConfig } from '@trace/shared/config'
import { createDiagnosticQueue } from '@trace/shared/queue'
import { createLogger } from '@trace/shared/runtime'
import { runDiagnostic } from './diagnose.js'

const env = readConfig(workerConfig)
const log = createLogger('diagnostic', env.LOG_LEVEL)
const db = openDatabase(env.DATABASE_URL)
const queue = createDiagnosticQueue(env.REDIS_URL)
queue.on('error', () => log.error('queue.connection_error'))
try {
  const receipt = await runDiagnostic(db, queue)
  log.info(receipt, 'diagnostic.verified')
} catch {
  log.error('diagnostic.failed')
  process.exitCode = 1
} finally {
  await Promise.all([queue.close(), db.$disconnect()])
}

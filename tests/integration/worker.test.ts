import { randomUUID } from 'node:crypto'
import { afterAll, expect, it } from 'vitest'
import { openDatabase } from '@trace/database'
import { workerConfig, readConfig } from '@trace/shared/config'
import { createDiagnosticQueue, jobName } from '@trace/shared/queue'
import { runDiagnostic } from '../../apps/worker/src/diagnose.js'

const env = readConfig(workerConfig)
const db = openDatabase(env.DATABASE_URL)
const queue = createDiagnosticQueue(env.REDIS_URL)
afterAll(async () => { await Promise.all([queue.close(), db.$disconnect()]) })

it('persists completion and preserves the first receipt on redelivery', async () => {
  const receipt = await runDiagnostic(db, queue)
  const first = await queue.getJob(receipt.id)
  expect(first).toBeDefined()
  await first!.retry('completed')
  await expect.poll(() => first!.getState(), { timeout: 10000 }).toBe('completed')
  expect(await db.diagnosticReceipt.findUnique({ where: { id: receipt.id } })).toEqual(receipt)
})
it('rejects mismatched payloads before writing any receipt', async () => {
  const id = randomUUID()
  const job = await queue.add(jobName, { id }, { jobId: randomUUID() })
  await expect.poll(() => job.getState(), { timeout: 10000 }).toBe('failed')
  expect(await db.diagnosticReceipt.findUnique({ where: { id } })).toBeNull()
})

import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Database } from '@trace/database'
import { createDiagnosticQueue, jobName } from '@trace/shared/queue'

export async function runDiagnostic(db: Database, queue: ReturnType<typeof createDiagnosticQueue>) {
  const id = randomUUID()
  const job = await queue.add(jobName, { id }, { jobId: id })
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const state = await job.getState()
    if (state === 'failed') throw new Error('Diagnostic job failed')
    if (state === 'completed') return db.diagnosticReceipt.findUniqueOrThrow({ where: { id } })
    await delay(200)
  }
  throw new Error('Timed out waiting for the diagnostic worker')
}

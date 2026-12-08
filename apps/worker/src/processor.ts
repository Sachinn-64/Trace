import { recordCompletion, type Database } from '@trace/database'
import { diagnostic, jobName } from '@trace/shared/queue'
import { UnrecoverableError } from 'bullmq'

export function processor(db: Database) {
  return async (job: { name: string, data: unknown, id?: string | undefined }) => {
    const parsed = diagnostic.safeParse(job.data)
    if (job.name !== jobName || !parsed.success || parsed.data.id !== job.id) {
      throw new UnrecoverableError('Invalid diagnostic job')
    }
    await recordCompletion(db, parsed.data.id)
  }
}

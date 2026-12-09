import { openDatabase, reviewCallers } from '@trace/database'
import { reviewMessage } from '@trace/shared/github'
import { readConfig, workerConfig } from '@trace/shared/config'

const [installationId, repositoryId, reviewId] = process.argv.slice(2)
const scope = reviewMessage.pick({ installationId: true, repositoryId: true, reviewId: true })
  .safeParse({ installationId, repositoryId, reviewId })
if (!scope.success) {
  process.stderr.write('Usage: pnpm review:callers <installation-id> <repository-id> <review-uuid>\n')
  process.exitCode = 1
} else {
  const db = openDatabase(readConfig(workerConfig).DATABASE_URL)
  try {
    const result = await reviewCallers(db, scope.data)
    if (result) process.stdout.write(JSON.stringify(result, null, 2) + '\n')
    else { process.stderr.write('No index for this review in the active installation.\n'); process.exitCode = 1 }
  } catch {
    process.stderr.write('Could not read the review index.\n')
    process.exitCode = 1
  } finally { await db.$disconnect() }
}

import { PrismaClient } from '@prisma/client'

export function openDatabase(url: string) {
  return new PrismaClient({ datasourceUrl: url })
}

export type Database = ReturnType<typeof openDatabase>

export async function checkDatabase(db: Database) {
  // Reading the migrated table checks connectivity and detects missing migrations.
  await db.diagnosticReceipt.findFirst({ select: { id: true } })
}

export async function recordCompletion(db: Database, id: string) {
  // Concurrent/retried deliveries preserve the first receipt and its timestamp.
  await db.diagnosticReceipt.createMany({ data: [{ id }], skipDuplicates: true })
}

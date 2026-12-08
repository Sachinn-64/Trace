import pino, { type Logger } from 'pino'

export function createLogger(service: string, level: string) {
  return pino({ name: service, level, timestamp: pino.stdTimeFunctions.isoTime })
}

// Log fixed event names and known-safe IDs. Driver errors may contain credentials.
export function onShutdown(log: Logger, close: () => Promise<void>) {
  let closing = false
  const shutdown = async (signal: string) => {
    if (closing) return
    closing = true
    log.info({ signal }, 'shutdown.started')
    const deadline = setTimeout(() => {
      log.error('shutdown.timed_out')
      process.exit(1)
    }, 15_000)
    deadline.unref()
    try {
      await close()
      log.info('shutdown.complete')
    } catch {
      log.error('shutdown.failed')
      process.exitCode = 1
    } finally {
      clearTimeout(deadline)
    }
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
}

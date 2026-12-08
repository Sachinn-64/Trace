# Architecture

Trace runs three processes. The Next.js page calls the Express API over HTTP. The API checks PostgreSQL and Redis. A separate BullMQ worker consumes diagnostic jobs, so changing worker concurrency doesn't require restarting the API.

## What happens to a job

1. `pnpm job:smoke` creates a UUID and uses it as the BullMQ job ID.
2. The worker checks the job name and payload, then inserts the UUID into PostgreSQL's `DiagnosticReceipt` table.
3. The handler returns and BullMQ marks the job complete. The CLI reads the receipt and logs its timestamp.

A worker can stop after the insert and before the acknowledgement. On redelivery the insert skips the existing primary key, preserving the first completion time. An invalid payload fails immediately. Other processing errors get up to three attempts with exponential backoff.

Compose runs Redis with append-only persistence and eviction disabled. BullMQ expires old jobs. Receipts stay in PostgreSQL after the Redis job expires.

## What the status page checks

| Endpoint | Check |
| --- | --- |
| `GET /health` | Express can answer an HTTP request. |
| `GET /ready` | Prisma can read `DiagnosticReceipt` and Redis answers `PING`. A failed check returns HTTP 503. |

Readiness runs both probes concurrently. Each gets 2.5 seconds. If a probe is still waiting, subsequent requests share that operation. This keeps polling from piling up database queries during an outage.

The page shows unknown service states if it can't read the API response. A stopped worker can coexist with a green readiness check. Run `pnpm job:smoke` to exercise the consumer.

## Shutdown

On SIGINT or SIGTERM the API stops accepting connections and the worker finishes active jobs before closing its clients. Each process has 15 seconds to drain. An interrupted job can be delivered again.

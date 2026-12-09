# Architecture

Trace runs three processes. The Next.js page calls the Express API over HTTP. The API checks PostgreSQL and Redis. The worker process consumes separate BullMQ queues for diagnostic jobs and GitHub retrievals. Each consumer uses the configured concurrency.

## Diagnostic jobs

1. `pnpm job:smoke` creates a UUID and uses it as the BullMQ job ID.
2. The worker checks the job name and payload, then inserts the UUID into PostgreSQL's `DiagnosticReceipt` table.
3. The handler returns and BullMQ marks the job complete. The CLI reads the receipt and logs its timestamp.

A worker can stop after the insert and before the acknowledgement. On redelivery the insert skips the existing primary key, preserving the first completion time. An invalid payload fails immediately. Other processing errors get up to three attempts with exponential backoff.

Compose runs Redis with append-only persistence and eviction disabled. BullMQ expires old jobs. Receipts stay in PostgreSQL after the Redis job expires.

## From webhook to diff

Express authenticates the original request bytes with HMAC-SHA256, then validates the event. A PostgreSQL transaction records the delivery ID, installation and repository state, PR commits, review and pending job. An installation-scoped advisory lock orders conflicting local writes. The unique review key includes the PR, both commit SHAs and the configuration version. Repeated delivery IDs return success without repeating the transaction's effects.

The pending `ReviewJob` row is the outbox. A dispatcher sends a BullMQ signal using the review UUID as the job ID. An overdue row is sent again even if Redis previously accepted the signal. PostgreSQL keeps the retry time, attempt count and lease while work is pending. The consumer loads the job from PostgreSQL and claims a two-minute lease. Completion must present the same lease. Removing a repository or accepting a newer revision can therefore invalidate an in-flight write.

The worker requests an installation token scoped to one repository with read access to contents and pull requests. Tokens stay in memory. It verifies the repository ID, PR state and base and head SHAs, streams the GitHub comparison between those two commits, then checks the PR again. A successful retrieval stores the title, byte count and SHA-256 digest. Fetch-only workers discard the diff after hashing. An AI-enabled worker also retains up to 512 KiB in memory until the post-fetch freshness check passes.

Older PR events are ignored using GitHub's update timestamp. Events tied to the same second can enqueue competing revisions, which the worker resolves against GitHub. Installation deletion leaves a permanent tombstone. Repository membership changes can re-enable a removed repository. GitHub's token scope and request-time access checks still govern reads.

Octokit handles App JWT signing and installation token caching. The client refreshes a rejected token once. Requests time out after eight seconds, the read loop has a 45-second deadline and diffs over 16 MiB fail explicitly. Failed network requests use persisted exponential backoff with at most five claims. A 403 or 429 defers other jobs for that installation using the retry or reset headers, with a one-minute fallback. An inaccessible resource or superseded commit ends as `STALE`.

## Diff-only bug reviews

`packages/diff-engine` parses Git file headers and hunk ranges, including the old and new line numbers. Hunk counts must agree with the supplied lines. LEFT locations refer to the old side of GitHub's three-dot comparison and RIGHT to the proposed revision. The engine excludes binary files, dependencies, build output and common generated filenames. Operator exclusions apply to either path of a rename.

`packages/review-engine` selects whole JS/TS hunks in patch order. Diffs above 512 KiB or 20,000 lines are skipped. For smaller diffs, hunks that exceed the remaining context budget are counted as omitted. A run with zero eligible hunks or a cost estimate over the configured ceiling skips the model call. The optional cost estimate uses serialized request bytes plus an allowance for input overhead and the configured output token limit. Actual usage comes from the response.

The bug agent sends a fixed instruction and a separate JSON input containing line records. The OpenAI adapter in `packages/ai` uses strict structured output, no tools, a 30-second timeout and `store: false`. That flag controls response storage at the API. Trace still sends the selected source text to the configured provider. Only the returned findings and their evidence are stored locally.

A candidate needs a changed line within its primary range, a valid diff side and an exact quote of the whole range. Related evidence must match a location in the same request. Duplicate candidates and mismatches are counted by reason. A matching quote establishes where the claim came from. The model's confidence value is an uncalibrated signal.

Immediately before the API call, the worker records a reservation against the active database lease. If it crashes after reserving, the next consumer marks the job failed with `analysis_interrupted`. This can abandon a call that never reached the provider, but protects against a second charge after an ambiguous failure. An explicit HTTP 429 rejection releases the reservation and schedules a bounded retry using the provider delay. Other ambiguous provider failures are terminal. Retrieval still uses its existing retry policy. The lease also guards the transaction that writes findings, usage and terminal status together. An invalidated job cannot save late results.

## What the status page checks

| Endpoint | Check |
| --- | --- |
| `GET /health` | Express can answer an HTTP request. |
| `GET /ready` | Prisma can read `DiagnosticReceipt` and Redis answers `PING`. With the webhook enabled, Prisma also reads `ReviewJob`. A failed check returns HTTP 503. |

Readiness runs both probes concurrently. Each gets 2.5 seconds. If a probe is still waiting, subsequent requests share that operation. This keeps polling from piling up database queries during an outage.

The page shows unknown service states if it can't read the API response. A stopped worker can coexist with a green readiness check. Run `pnpm job:smoke` to exercise the consumer.

## Shutdown

On SIGINT or SIGTERM the API stops accepting connections and the worker finishes active jobs before closing its clients. Each process has 15 seconds to drain. An interrupted job can be delivered again.

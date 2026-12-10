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

The pending `ReviewJob` row is the outbox. A dispatcher sends a BullMQ signal using the review UUID as the job ID. An overdue row is sent again even if Redis previously accepted the signal. PostgreSQL keeps the retry time, attempt count and lease while work is pending. The consumer loads the job from PostgreSQL and claims a two-minute lease, extended to five minutes for an index-enabled run. Completion must present the same lease. Removing a repository or accepting a newer revision can therefore invalidate an in-flight write.

The worker requests an installation token scoped to one repository with read access to contents and pull requests. Tokens stay in memory. It verifies the repository ID, PR state and base and head SHAs, streams the GitHub comparison between those two commits, then checks the PR again. A successful retrieval stores the title, byte count and SHA-256 digest. Fetch-only workers discard the diff after hashing. An AI-enabled worker also retains up to 512 KiB in memory until the post-fetch freshness check passes.

Older PR events are ignored using GitHub's update timestamp. Events tied to the same second can enqueue competing revisions, which the worker resolves against GitHub. Installation deletion leaves a permanent tombstone. Repository membership changes can re-enable a removed repository. GitHub's token scope and request-time access checks still govern reads.

Octokit handles App JWT signing and installation token caching. The client refreshes a rejected token once. Requests time out after eight seconds, the read loop has a 45-second deadline and diffs over 16 MiB fail explicitly. Failed network requests use persisted exponential backoff with at most five claims. A 403 or 429 defers other jobs for that installation using the retry or reset headers, with a one-minute fallback. An inaccessible resource or superseded commit ends as `STALE`.

## Diff-only bug reviews

`packages/diff-engine` parses Git file headers and hunk ranges, including the old and new line numbers. Hunk counts must agree with the supplied lines. LEFT locations refer to the old side of GitHub's three-dot comparison and RIGHT to the proposed revision. The engine excludes binary files, dependencies, build output and common generated filenames. Operator exclusions apply to either path of a rename.

`packages/review-engine` selects whole JS/TS hunks in patch order. Diffs above 512 KiB or 20,000 lines are skipped. For smaller diffs, hunks that exceed the remaining context budget are counted as omitted. A run with zero eligible hunks or a cost estimate over the configured ceiling skips the model call. The optional cost estimate uses serialized request bytes plus an allowance for input overhead and the configured output token limit. Actual usage comes from the response.

The bug agent sends a fixed instruction and a separate JSON input containing line records. The OpenAI adapter in `packages/ai` uses strict structured output, no tools, a 30-second timeout and `store: false`. That flag controls response storage at the API. Trace still sends the selected source text to the configured provider. Only the returned findings and their evidence are stored locally.

A candidate needs a changed line within its primary range, a valid diff side and an exact quote of the whole range. Related evidence must match a location in the same request. Duplicate candidates and mismatches are counted by reason. A matching quote establishes where the claim came from. The model's confidence value is an uncalibrated signal.

Immediately before the API call, the worker records a reservation against the active database lease. If it crashes after reserving, the next consumer marks the job failed with `analysis_interrupted`. This can abandon a call that never reached the provider, but protects against a second charge after an ambiguous failure. An explicit HTTP 429 rejection releases the reservation and schedules a bounded retry using the provider delay. Other ambiguous provider failures are terminal. Retrieval still uses its existing retry policy. The lease also guards the transaction that writes findings, usage and terminal status together. An invalidated job cannot save late results.

## Validation and GitHub delivery

In validate and publish modes, Trace reserves part of the output-token budget for a second request to the configured model. The validator receives the candidate claims and previously selected hunks from the cited files. It looks for a triggering case, an evidenced contract, impact and a fix. A supported verdict must identify a changed line whose text matches the reviewed side. Trace records the rationale, prompt and model versions, separate token counts and combined estimated cost. This pass still depends on the model and the available patch context.

Publish mode inserts a `Publication` row in the transaction that saves the analysis. A worker polls that table and claims one stage using a 90-second lease. The first stage posts a single COMMENT review with the summary and at most five distinct inline locations ordered by severity. The second posts a completed neutral Check. Only RIGHT-side findings produce annotations since the Check belongs to the head commit. Both requests name the exact reviewed SHA. Before each write the worker checks the open PR and both SHAs, verifies the locations against GitHub's current PR diff, then checks the PR again. GitHub can advance the branch between that final read and the write. Pinning the payload keeps it attached to the reviewed revision.

Before sending a POST the worker records its intent. A confirmed result saves the remote ID. If the process dies or the response is lost, the next worker searches the App's reviews for its hidden publication marker or its Checks for the external ID and SHA. A definitive rejection can retry according to its status and rate-limit headers. An ambiguous write gets lookup attempts only. After six unsuccessful attempts the worker records the unresolved outcome for inspection. This can leave a publication incomplete if the worker crashed before sending. The separate review and Check IDs allow recovery after either stage.

## Repository symbol index

With `REPOSITORY_INDEX=on`, the worker resolves the immutable PR head to a Git tree using its read-scoped installation token. It selects regular JS/TS blobs using the review exclusions and verifies each returned blob against its Git object ID. A truncated tree or oversized input records a skip. The initial limits are 20,000 tree entries, 80 eligible files, 96 KiB per file and 1 MiB of eligible source. The worker downloads at most four blobs at a time. [GitHub trees](https://docs.github.com/en/rest/git/trees) · [GitHub blobs](https://docs.github.com/en/rest/git/blobs)

The compiler runs in a child process with a 12-second deadline, a 192 MiB V8 old-space limit and a credential-free environment. Its compiler host reads the supplied file map. A fixed module resolver follows relative imports between snapshot files. Repository build scripts, dependencies and compiler plugins do not run. The collector records exported functions and function-valued variables, including direct calls through import aliases and re-exports. Each call points to a declaration in the same snapshot. Locations use one-based line numbers and UTF-16 columns.

PostgreSQL stores paths, blob IDs, declaration ranges and call sites. The head-only index discards source text after parsing. The snapshot key includes installation, repository, head SHA and a hash of index version and exclusion rules. Multiple PRs can reuse the graph. Each review records its own intersection of changed lines with surviving head declarations, including a deletion inside a function. The transaction that completes the review also saves the index, guarded by the same lease. Superseded jobs cannot attach a late graph. `review:callers` scopes its query by installation, repository and review and checks that repository access is active.

In compare mode, the worker obtains the merge base from GitHub’s immutable base/head comparison. It reads and compiles both bounded source trees so the compiler locations and caller text share a revision. Public export names are matched within modules, including Git file renames. Trace pairs a renamed export only when the declaration text, with its name removed, matches uniquely among the removed and added names. Concurrent body edits or ambiguous matches can appear as separate removals and additions. [GitHub commit comparison](https://docs.github.com/en/rest/commits/commits#compare-two-commits)

The graph stores the enclosing exported function on each call when the compiler can identify it. A nested callback begins a new scope. Older snapshots retain their direct calls, and the new index version builds fresh graphs for new reviews. The export comparison follows named and star re-exports through the repository to distinguish runtime exports from type-only paths.

Each review can retain up to 50 export changes and 16 caller excerpts of 1,500 bytes each. The worker prefers the enclosing function when it fits within 20 lines and the byte limit. Otherwise it takes a window of up to four lines around the call. Every excerpt records the commit, blob, path, side and call line. A historical call can be shown at the head when the caller blob is identical. Its origin identifies that text match separately from a call resolved by the head compiler. An edited caller requires fresh head resolution. Calls to a shared underlying declaration can use different import routes, which the reviewer must consider.

Direct callers across the selected changes get the first excerpt slots. For each of the first two direct head calls, the worker considers up to two callers of its enclosing exported function. It skips recursion and records the intermediate function, file and call line in the downstream excerpt. The model receives this excerpt only if the direct call also fits in the request on the same revision.

Diff hunks take priority in the model input budget. Extra caller excerpts can support related locations for the relevant export. Evidence checks match the cited range and text, and both review passes receive the selected caller context. The publisher reads the comparison saved with that review and prints revision-specific related quotes. Inline comments still require an eligible changed line. The collector follows at most two calls. Dynamic dispatch, calls through unindexed functions and tsconfig path aliases remain outside its scope.

## What the status page checks

| Endpoint | Check |
| --- | --- |
| `GET /health` | Express can answer an HTTP request. |
| `GET /ready` | Prisma can read `DiagnosticReceipt` and Redis answers `PING`. With the webhook enabled, Prisma also reads `ReviewJob`. A failed check returns HTTP 503. |

Readiness runs both probes concurrently. Each gets 2.5 seconds. If a probe is still waiting, subsequent requests share that operation. This keeps polling from piling up database queries during an outage.

The page shows unknown service states if it can't read the API response. A stopped worker can coexist with a green readiness check. Run `pnpm job:smoke` to exercise the consumer.

## Shutdown

On SIGINT or SIGTERM the API stops accepting connections and the worker finishes active jobs before closing its clients. Each process has 15 seconds to drain. An interrupted job can be delivered again.

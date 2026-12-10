# Running Trace

## Local development

You can run the status page and exercise the queue without GitHub or OpenAI credentials. From the workspace root, use Node 22, pnpm 9.12.0 and Docker Compose v2.

```sh
corepack enable
cp .env.example .env
pnpm install --frozen-lockfile
docker compose up -d --wait
pnpm db:migrate
pnpm dev
```

Open the [status page](http://127.0.0.1:3000). To check the worker as well, run this in a second terminal.

```sh
pnpm job:smoke
```

Look for `diagnostic.verified` and a job ID. The CLI logs that event after BullMQ marks the job complete and the CLI finds the same ID in PostgreSQL. If it times out, check the worker logs for `worker.ready`.

Press Ctrl+C to stop the apps. `docker compose stop` stops PostgreSQL and Redis and keeps their volumes.

### Local ports and connection settings

| Service | Default | Setting |
| --- | --- | --- |
| API | 127.0.0.1:4000 | Keep `API_PORT` and `TRACE_API_URL` in sync. |
| PostgreSQL | 127.0.0.1:55432 | Update `DATABASE_URL` when changing the port, database name or credentials. |
| Redis | 127.0.0.1:56379 | Update `REDIS_URL` when changing `REDIS_PORT`. |

The example database password is for local use. PostgreSQL reads its initial credentials when it creates the volume. Changing the password in `.env` alone won't update an existing database.


## Connect a GitHub App

1. Register a development GitHub App. Give it read access to **Contents** and **Pull requests**. GitHub also grants read access to metadata. Subscribe to **Pull request** events. GitHub sends installation and repository-selection events automatically.
2. Enable webhooks, choose **application/json** where applicable, and set the webhook URL to `https://<your-api-host>/webhooks/github`. For local development, forward that path through an HTTPS tunnel to the Express port. Generate a random webhook secret and enter the same value in GitHub and the API environment.
3. Generate an App private key and keep the PEM outside the workspace. Configure the following variables using the App ID from the App settings.
4. Apply migrations with `pnpm db:migrate`, restart `pnpm dev`, then install the App on a test repository. Open a PR and push a second commit to exercise the synchronize event.

| Process | Variable | Value |
| --- | --- | --- |
| API | `GITHUB_WEBHOOK_SECRET` | Webhook signing secret |
| Worker | `GITHUB_APP_ID` | Numeric App ID |
| Worker | `GITHUB_PRIVATE_KEY_PATH` | Absolute path to the readable PEM file |

Without credentials the status page and diagnostic worker still run. The webhook route returns 503 without its secret. Once the API is configured it can accept work while the GitHub worker is offline. Look for `reviews.configured` with `enabled: true` in the worker logs.

In the App's **Recent deliveries**, a supported event should return 202. Inspect the latest retrievals with the following command.

```sh
docker compose exec postgres psql -U trace -d trace -c 'SELECT "headSha", status, reason, "diffBytes" FROM "Review" ORDER BY "updatedAt" DESC LIMIT 10'
```

Use your configured database name and user if you changed the defaults. `FETCHED` means the worker read the matching diff and confirmed the revision. A 401 points to a signature mismatch. A 503 for a configured webhook means the API could not confirm durable acceptance. Redeliver the event from GitHub after restoring the database.

## Enable the bug reviewer

Configure the GitHub App first. In the worker environment, set `OPENAI_API_KEY` and `OPENAI_REVIEW_MODEL` together. Choose a model available to your API project that supports structured outputs on the Responses API. Enabling these settings allows this worker to send eligible diff hunks from its connected repositories to OpenAI. Without them it keeps the fetch-only workflow. [Structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)

Run `pnpm db:migrate`, restart the worker and open or update a JS/TS PR. Existing completed reviews aren't backfilled. A scheduled review can finish as `FETCHED` (retrieval only), `ANALYZED` (model response processed), `SKIPPED` (no eligible input or over budget), `STALE` or `FAILED`. A successful AI run can have zero findings. By default, results stay in PostgreSQL.

| Worker setting | Effect |
| --- | --- |
| `REVIEW_CONTEXT_BYTES` | Maximum serialized diff context per request. Defaults to 24,000 bytes. |
| `REVIEW_OUTPUT_TOKENS` | Total generated-token budget across bug detection and validation. Defaults to 2,048. |
| `REVIEW_EXCLUDE_PATHS` | Comma-separated files or directory prefixes, relative to the repository root. Applies to both sides of renames. |
| `REVIEW_INPUT_USD_PER_MTOK`, `REVIEW_OUTPUT_USD_PER_MTOK`, `REVIEW_MAX_COST_USD` | Optional estimated spending ceiling per run. Set all three using your model's input and output rates per million tokens. |

Use the local PostgreSQL database to inspect the lines and evidence for a review.

```sh
docker compose exec postgres psql -U trace -d trace -c 'SELECT "reviewId", severity, path, "startLine", title, evidence FROM "Finding" ORDER BY "reviewId", path, "startLine"'
```

`BugAnalysis` records the model snapshot reported by the provider, prompt version, token usage, coverage in hunks and reasons that candidates were dropped. `EVIDENCE_MATCHED` means the quoted lines matched the selected diff. Set `REVIEW_DELIVERY=validate` to have the worker assess each matching claim in a second model call. Inspect `Finding.validationStatus`, `validationLine` and `validationRationale` for the decision. A missing answer, insufficient context or an exhausted budget withholds the finding.

## Publish to GitHub

1. Give the GitHub App **Pull requests: Read and write** and **Checks: Read and write**. Keep **Contents: Read-only** for retrieval. Approve the permission update on the installation.
2. Set `REVIEW_DELIVERY=publish` alongside the existing GitHub and OpenAI worker settings. Restart every worker with the same configuration. Use `off` for the original single-pass reviewer or `validate` for local validation.
3. Open or update a JS/TS PR. An analyzed revision receives a summary and up to five inline findings, followed by a neutral **Trace review** Check. A summary with zero comments reports how much of the diff was reviewed and how many candidates Trace withheld.

Inspect both deliveries with this query.

```sh
docker compose exec postgres psql -U trace -d trace -c 'SELECT "reviewId", status, reason, attempts, "remoteReviewId", "remoteCheckId" FROM "Publication" ORDER BY "updatedAt" DESC LIMIT 10'
```

`PUBLISHED` means GitHub returned or confirmed both IDs. `STALE` means the PR or access changed. For `FAILED`, inspect the reason and App permissions. For `UNCERTAIN`, inspect the PR reviews and commit Checks for the publication ID before taking any manual action. Switching out of publish mode pauses outstanding deliveries once publishing workers stop.

## Find callers of changed exports

Configure the GitHub App with read access to Contents and Pull requests. Set `REPOSITORY_INDEX=on` on every worker, run `pnpm db:migrate`, restart the workers and open or update a JS/TS PR. Indexing works with the fetch-only reviewer and needs no model key. It applies to newly processed revisions.

Find the IDs for a local review and inspect its callers.

```sh
docker compose exec postgres psql -U trace -d trace -c 'SELECT p."installationId", p."repositoryId", i."reviewId", i."skipReason" FROM "ReviewIndex" i JOIN "Review" r ON r.id = i."reviewId" JOIN "PullRequest" p ON p.id = r."pullRequestId" ORDER BY r."updatedAt" DESC LIMIT 10'
pnpm review:callers <installation-id> <repository-id> <review-uuid>
```

Replace the three arguments with values from the same row. The command prints the head SHA, changed exported functions, and the file, line and column of each resolved call. It returns up to 50 changed symbols and 20 call sites per symbol, with totals. A `skipReason` explains an incomplete index. An empty call list means the index found no supported direct call.

### Compare the merge base and head

Set `REPOSITORY_INDEX=compare`, apply migrations and restart the workers to analyze new revisions. `review:callers` then includes public export changes, both commit SHAs and source excerpts from affected callers. With AI review enabled, this setting allows the worker to send selected caller code from outside the PR diff to the configured model. A downstream excerpt with a `via` field identifies the intermediate function and the line where it calls the changed export. `BugAnalysis.callerExcerpts` records how many excerpts fit the generation request.

Run `pnpm eval:callers` for the offline fixtures. The rename cases show a broken and a repaired import. The two-hop cases compare direct-only retrieval with retrieval through a wrapper and check for the exact downstream read in both its guarded and unguarded forms. With a configured OpenAI reviewer, `pnpm eval:callers --live` runs the two rename fixtures through diff-only and caller-aware review and prints findings, validation, latency and token usage. This sends fixture source to the provider and can make up to eight paid requests. Compare the findings against the expected import failure in each case.

## Code map

| Where | What lives there |
| --- | --- |
| [apps/web](../apps/web) | Next.js status page for API and dependency checks |
| [apps/api](../apps/api) | Express webhook, health, and readiness routes |
| [apps/worker](../apps/worker) | Queue consumers and review scheduling |
| [packages/github](../packages/github) | Webhook signatures, installation tokens, PR retrieval, reviews and Checks |
| [packages/code-intelligence](../packages/code-intelligence) | TypeScript symbol resolution and direct call sites |
| [packages/diff-engine](../packages/diff-engine) | Unified diff parsing and old/new line coordinates |
| [packages/review-engine](../packages/review-engine) and [packages/ai](../packages/ai) | Bug-review prompt, evidence checks, and structured model output |
| [packages/database](../packages/database) and [packages/shared](../packages/shared) | Prisma schema, durable job state, shared configuration, and message types |

## Tests and builds

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Run `pnpm test:integration` with all three apps running against a migrated development database. The tests write diagnostic receipts and submit an invalid job to check error handling. The GitHub integration tests migrate a temporary PostgreSQL schema and use a dedicated Redis queue and a test HTTP transport. The development database user needs permission to create a schema. Set `TEST_WEB_URL` if the web app uses a different port.

To start a single process, use the workspace package name. This starts the worker.

```sh
pnpm exec dotenv -e .env -- pnpm --filter @trace/worker start
```

The API and web packages are `@trace/api` and `@trace/web`. Run `pnpm build` before starting the web package in production mode.

## Database changes

Edit `packages/database/prisma/schema.prisma`, then create a migration against a development database.

```sh
pnpm exec dotenv -e .env -- pnpm --filter @trace/database exec prisma migrate dev --name your_change
pnpm db:generate
```

Use `pnpm db:migrate` to apply existing migrations. See [architecture](architecture.md) for job delivery and health checks, and the [roadmap](roadmap.md) for planned work.

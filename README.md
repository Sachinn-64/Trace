# Trace

Beyond diffs. Before failures.

Trace receives GitHub pull request events and retrieves the diff for the recorded base and head commits. Review analysis is the next milestone.

## Local development

Use Node 22, pnpm 9.12.0 and Docker Compose v2. Run the setup commands from the workspace root.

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

## Local settings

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

In the App's **Recent deliveries**, a supported event should return 202. Check the latest retrievals locally with:

```sh
docker compose exec postgres psql -U trace -d trace -c 'SELECT "headSha", status, reason, "diffBytes" FROM "Review" ORDER BY "updatedAt" DESC LIMIT 10'
```

Use your configured database name and user if you changed the defaults. `FETCHED` means the worker read the matching diff and confirmed the revision. A 401 points to a signature mismatch. A 503 for a configured webhook means the API could not confirm durable acceptance. Redeliver the event from GitHub after restoring the database.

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

Use `pnpm db:migrate` to apply existing migrations. See [architecture](docs/architecture.md) for job delivery and health checks, and the [roadmap](docs/roadmap.md) for planned work.

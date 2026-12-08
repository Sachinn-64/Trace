# Trace

Beyond diffs. Before failures.

Trace is a GitHub pull request reviewer in development. Today you can run the API, check its database and Redis connections, and send a diagnostic job through the worker. GitHub integration is the next milestone.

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

## Tests and builds

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Run `pnpm test:integration` with all three apps running against a migrated development database. The tests write diagnostic receipts and submit an invalid job to check error handling. Set `TEST_WEB_URL` if the web app uses a different port.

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

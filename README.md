# Trace

*Beyond diffs. Before failures.*

AI-assisted review for JavaScript and TypeScript pull requests. Trace checks findings against the diff and can post them inline on GitHub.

![An inventory fixture changes >= to >. Trace matches a finding about exact-stock orders to line 5 of the diff.](docs/assets/review-workflow.gif)

## From webhook to worker

![The API verifies the webhook. PostgreSQL records the job, BullMQ delivers it through Redis, and the worker fetches the revision.](docs/assets/job-delivery.gif)

## When a new commit arrives

![The worker starts on commit A. A push moves the PR to commit B, so the worker marks the outdated revision stale.](docs/assets/revision-check.gif)

## Local development

<details>
<summary>Start Trace locally</summary>

Use Node 22, pnpm 9.12.0 and Docker Compose v2.

```sh
corepack enable
cp .env.example .env
pnpm install --frozen-lockfile
docker compose up -d --wait
pnpm db:migrate
pnpm dev
```

Open the [status page](http://127.0.0.1:3000). Run `pnpm job:smoke` to check the worker or `pnpm eval:callers` to see which downstream code a review can retrieve offline.

</details>

[Setup guide](docs/setup.md) · [Connect GitHub](docs/setup.md#connect-a-github-app) · [Enable AI review](docs/setup.md#enable-the-bug-reviewer) · [Publish reviews](docs/setup.md#publish-to-github) · [Compare callers](docs/setup.md#compare-the-merge-base-and-head) · [Architecture](docs/architecture.md) · [Roadmap](docs/roadmap.md)

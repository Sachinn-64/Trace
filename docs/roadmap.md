# Roadmap

## Phase 1 · Local stack

Working locally. The status page reads live dependency checks, and `pnpm job:smoke` sends a job through Redis and verifies the worker's PostgreSQL receipt.

## Phase 2 · GitHub App

Implemented signed webhooks, installation and repository membership, durable review scheduling and read-only PR retrieval. The local integration suite exercises the route, database, Redis dispatcher and consumer with a test GitHub transport. A live development App installation is still needed to verify GitHub delivery and permissions.

## Phase 3 · Diff-only bug review

Implemented a typed Git diff parser, one OpenAI adapter, a bug-detection prompt and evidence checks. The worker persists results and usage under the same review lease. The fixed inventory PR fixture exercises a changed comparison, invented evidence, duplicate findings and context limits. Local tests use a controlled provider response. Live credentials are needed to evaluate model quality.

## Phase 4 · Validation and publishing

Implemented opt-in claim validation, commit-pinned informational reviews and neutral Checks. The worker records each GitHub write and reconciles ambiguous responses. Live App permissions and comment rendering still need a development installation.

## Next · Phase 5

Start with immutable JS/TS snapshots and TypeScript symbol resolution. Use a two-file fixture to verify that a changed export leads back to its caller. Commit-scoped dependency traversal and reusable semantic chunks establish the basis for hybrid retrieval.

## Later milestones

| Phase | Deliverable |
| --- | --- |
| 5 | Commit-aware JS/TS indexing, dependency graph and hybrid retrieval |
| 6 | Specialized agents with bounded concurrency and review budgets |
| 7 | Isolated analyzers, cross-file evidence and more selective validation |
| 8 | GitHub sign-in, repository management, findings and measured analytics |
| 9 | Repository memory, interactive findings and authorized fix suggestions |
| 10 | Evaluation, observability, load testing and deployment hardening |

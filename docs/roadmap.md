# Roadmap

## Phase 1 · Local stack

Working locally. The status page reads live dependency checks, and `pnpm job:smoke` sends a job through Redis and verifies the worker's PostgreSQL receipt.

## Phase 2 · GitHub App

Implemented signed webhooks, installation and repository membership, durable review scheduling and read-only PR retrieval. The local integration suite exercises the route, database, Redis dispatcher and consumer with a test GitHub transport. A live development App installation is still needed to verify GitHub delivery and permissions.

## Next · Phase 3

Parse unified diffs into typed changes with old and new line numbers. Pass the retrieved diff to one bug-detection provider and validate its structured response against the reviewed files. Keep a small fixed PR fixture for evaluation before adding more agents.

## Later milestones

| Phase | Deliverable |
| --- | --- |
| 3 | Typed diff engine, one model provider, bug detection and an initial orchestrator |
| 4 | Evidence validation, freshness checks, informational reviews and Checks API publishing |
| 5 | Commit-aware JS/TS indexing, dependency graph and hybrid retrieval |
| 6 | Specialized agents with bounded concurrency and review budgets |
| 7 | Isolated analyzers, cross-file evidence and more selective validation |
| 8 | GitHub sign-in, repository management, findings and measured analytics |
| 9 | Repository memory, interactive findings and authorized fix suggestions |
| 10 | Evaluation, observability, load testing and deployment hardening |

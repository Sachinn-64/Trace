# Roadmap

## Phase 1 · Local stack

Working locally. The status page reads live dependency checks, and `pnpm job:smoke` sends a job through Redis and verifies the worker's PostgreSQL receipt.

## Phase 2 · GitHub App

Implemented signed webhooks, installation and repository membership, durable review scheduling and read-only PR retrieval. The local integration suite exercises the route, database, Redis dispatcher and consumer with a test GitHub transport. A live development App installation is still needed to verify GitHub delivery and permissions.

## Phase 3 · Diff-only bug review

Implemented a typed Git diff parser, one OpenAI adapter, a bug-detection prompt and evidence checks. The worker persists results and usage under the same review lease. The fixed inventory PR fixture exercises a changed comparison, invented evidence, duplicate findings and context limits. Local tests use a controlled provider response. Live credentials are needed to evaluate model quality.

## Next · Phase 4

Validate the underlying claims, recheck the current PR head, then publish a small number of informational comments and a summary. Track publication across partial GitHub failures before enabling write permissions.

## Later milestones

| Phase | Deliverable |
| --- | --- |
| 4 | Evidence validation, freshness checks, informational reviews and Checks API publishing |
| 5 | Commit-aware JS/TS indexing, dependency graph and hybrid retrieval |
| 6 | Specialized agents with bounded concurrency and review budgets |
| 7 | Isolated analyzers, cross-file evidence and more selective validation |
| 8 | GitHub sign-in, repository management, findings and measured analytics |
| 9 | Repository memory, interactive findings and authorized fix suggestions |
| 10 | Evaluation, observability, load testing and deployment hardening |

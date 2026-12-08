# Roadmap

## Phase 1 · Local stack

Working locally. The status page reads live dependency checks, and `pnpm job:smoke` sends a job through Redis and verifies the worker's PostgreSQL receipt.

## Phase 2 · GitHub App

The first end-to-end check is a signed PR webhook that produces one queued review for a specific base and head commit.

- Request read access to metadata, contents and pull requests. Scope tokens to the installation that owns the repository.
- Verify the signature on the raw request body. In one PostgreSQL transaction, record the delivery ID, PR commits, review ID and pending queue entry.
- Acknowledge the webhook after the transaction commits. Have a dispatcher retry pending entries with a stable job ID if Redis is unavailable.
- Fetch PR metadata and diffs using the installation token. Check the current head, PR state and installation access before continuing.

Test duplicate deliveries, a Redis outage after acceptance, an older event arriving after a new commit, a closed PR and a removed installation. Verify the full path on a development GitHub App.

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

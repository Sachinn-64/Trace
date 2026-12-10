# Roadmap

## Phase 1 · Local stack

Working locally. The status page reads live dependency checks, and `pnpm job:smoke` sends a job through Redis and verifies the worker's PostgreSQL receipt.

## Phase 2 · GitHub App

Implemented signed webhooks, installation and repository membership, durable review scheduling and read-only PR retrieval. The local integration suite exercises the route, database, Redis dispatcher and consumer with a test GitHub transport. A live development App installation is still needed to verify GitHub delivery and permissions.

## Phase 3 · Diff-only bug review

Implemented a typed Git diff parser, one OpenAI adapter, a bug-detection prompt and evidence checks. The worker persists results and usage under the same review lease. The fixed inventory PR fixture exercises a changed comparison, invented evidence, duplicate findings and context limits. Local tests use a controlled provider response. Live credentials are needed to evaluate model quality.

## Phase 4 · Validation and publishing

Implemented opt-in claim validation, commit-pinned informational reviews and neutral Checks. The worker records each GitHub write and reconciles ambiguous responses. Live App permissions and comment rendering still need a development installation.

## Phase 5 · Symbol indexing

The first milestone indexes a bounded head snapshot, resolves exported functions and their direct call sites, and records which declarations intersect the PR changes. The local caller lookup and two-file fixture exercise named import aliases across files.

Compare mode now tracks callable public exports on both sides of a PR and supplies verified caller excerpts to generation and validation. The fixture evaluation pairs a broken consumer with a repaired one and supports an optional live comparison. Model-quality improvement remains unmeasured.

Compare mode now follows calls through one exported intermediate function and retrieves the enclosing function when it fits the context budget. In the two offline wrapper fixtures, direct-only retrieval stopped at the wrapper. Two-hop retrieval returned the exact downstream line in both the guarded and unguarded cases. These checks measure retrieval only.

Next, persist reusable function chunks keyed by content and index version, and add commit-scoped lexical retrieval. Evaluate ranking against the direct and two-hop fixtures before adding vector search.

## Later milestones

| Phase | Deliverable |
| --- | --- |
| 5 | Commit-aware JS/TS indexing, dependency graph and hybrid retrieval |
| 6 | Specialized agents with bounded concurrency and review budgets |
| 7 | Isolated analyzers, cross-file evidence and more selective validation |
| 8 | GitHub sign-in, repository management, findings and measured analytics |
| 9 | Repository memory, interactive findings and authorized fix suggestions |
| 10 | Evaluation, observability, load testing and deployment hardening |

# Implementation plan (32 working hours within 48-hour window)

| Phase | Budget | Gate |
|---|---:|---|
| 1. Scope and architecture | 2h | Review this spec, resolve storage/provider decisions |
| 2. Foundation | 2h | Compose boots, health checks, lint/typecheck/build green |
| 3. DB/auth | 4h | Real DB migrations, two-user authorization tests |
| 4. Documents and worker | 6h | Upload/preview/replace/delete, failed jobs and races tested |
| 5. RAG and conversations | 5h | Grounded result, abstention, citations, injection fixtures |
| 6. UI | 6h | Complete end-to-end workspace, responsive and accessible |
| 7. Testing/hardening | 4h | P0 integration/E2E, live eval, fix failures |
| 8. Submission | 3h | README, actual AI log, demo, clean clone startup |

Time budgets are estimates, not promises. Reserve remaining window for rest and blockers. Parallelize isolated frontend work only after contracts stabilize; backend lifecycle changes sequentially. Cut optional features first. If table extraction is poor, disclose and show explicit warnings; do not mask it. If no cloud deployment, one-command Compose is expressly acceptable.

## Phase 2 — first coding task
Initialize pnpm workspace, Next.js App Router/Tailwind, Express TS API and shared Zod contracts. Add PostgreSQL/pgvector container, migration placeholder, API health endpoints, web-to-API same-origin proxy, separate worker entrypoint placeholder, Dockerfiles, compose, typed env config, .env.example, lint/typecheck/test/build scripts, GitHub Actions baseline. Pick compatible supported versions and commit lockfile. No auth, tables beyond necessary extensions, RAG or production feature implementation in this phase. Do not create fake functional screens. Verify `docker compose config`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and actual compose health where available. Report actual commands and blockers. Commit only reviewed changes.

## Suggested commits (create after real work)
chore: initialize workspace and compose; feat: implement secure sessions and database schema; feat: ingest versioned PDF documents; feat: add grounded retrieval and citations; feat: build document workspace; test: cover isolation and lifecycle races; docs: document tradeoffs and demo. Never fabricate history.

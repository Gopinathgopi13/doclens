# Start here

> **Current stack (amended 2026-12-11):** npm workspaces (not pnpm) and Prisma ORM/migrations (not Drizzle), both changed at the project owner's request. The decision history is kept in the "Phase N amendments" sections of docs/02, docs/03, docs/04 and docs/06; the original Phase 1 text below is preserved for context, with tool names updated where they are instructions. Setup and run instructions live in README.md.

This is the Phase 1 specification pack, not a working application. Copy these files into your Git repository. Review the choices (PostgreSQL-backed PDF storage, cookie sessions, pgvector, external AI provider, replacement/deletion history invalidation). Run only Phase 2 first. Update the docs if implementation decisions change.

## First prompt (Codex or Claude Code)

> Read AGENTS.md and all docs in order. Implement only Phase 2 (foundation) in docs/09-implementation-plan.md. Start by inspecting the repo. Build the npm-workspaces monorepo (originally specified as pnpm) with a Next.js/Tailwind frontend, strict TypeScript Express API, shared contracts, pgvector Docker Compose, migration runner, same-origin API proxy, worker entrypoint, typed environment config, CI and health checks. Keep the UI minimal in this phase; no feature code or fake data. Use compatible pinned dependencies and commit the lockfile. Keep secrets out of git. Run actual lint, typecheck, tests, build and Compose health verification as available. Report commands and results honestly, blockers, files changed and proposed next step. Do not proceed to authentication or document processing and do not commit until I review the diff.

## Submission checklist
- Repository with genuine incremental commit history.
- Deployed URL or one-command startup after documented environment configuration.
- README: actual setup, architecture, decisions/tradeoffs, omitted scope and biggest risks.
- AI setup and real mistake with verification.
- Short demo with one decision defended (suggestion: atomic version activation with owner-scoped retrieval and lifecycle invalidation).

After Phase 2 passes, use docs/03 and docs/06 to implement authentication and ownership first. Avoid working on visual design at the cost of required correctness.

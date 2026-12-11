# AI development log (fill with real evidence)

ViralLens requests the main AI prompts/rules and one example where AI was wrong and how you caught it. This is a template, not evidence of a completed incident.

| Date/time | Tool | Prompt / task | Output reviewed | Verification command/result | Decision |
|---|---|---|---|---|---|
| 2026-12-11 | Claude Code (Opus 5.5) | Phase 2 foundation: monorepo, API, worker, proxy, Compose, CI | All generated files reviewed in diff; versions checked against npm registry peer ranges | `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `docker compose up --build --wait`: all passed locally (see README "Verification") | Pending user review; not committed |
| 2026-12-11 | Claude Code (Opus 5.5) | Format new files with Prettier | Ran `prettier --write .` at repo root, which also reformatted the specification pack (docs/*, AGENTS.md, CLAUDE.md, START-HERE.md) | `git status` showed 13 unintended modified spec files | Reverted with `git checkout -- docs AGENTS.md CLAUDE.md START-HERE.md`; added them to `.prettierignore` |
| 2026-12-11 | Claude Code `/code-review` | Review of the Phase 2 diff | 9 findings: proxy timeout aborted streaming bodies; overstated lock-test claim in docs; error logs could carry driver `detail`; nested `.env` not docker-ignored; unbounded migration lock wait; body-parser error over-matching; proxy 502 for timeouts/client aborts; listen errors bypassed structured logging; empty AI-mistake section | All 9 fixed. Regression tests added for 1, 3, 5, 6, 7; 8 verified manually (EADDRINUSE → structured fatal line, exit 1) | Pending user review |
| 2026-12-11 | Claude Code (Opus 5.5) | Switch package manager from pnpm to npm workspaces (owner request) | Root `workspaces` (dependency order), `overrides` for ESLint 10 peers, `allowScripts` for esbuild, Dockerfile `npm ci` stages, CI `npm ci` | `npm ci`, `npm run format:check/lint/typecheck/build`, `npm test` (36 passed, 5 skipped), API tests with DB 28/28, `docker compose build --no-cache` + `up --wait` healthy | Pending user review |

## Actual AI mistake (complete before submission)
- Tool and exact prompt or linked transcript: Claude Code (Opus 5.5), Phase 2 foundation task ("Implement only Phase 2 — Project Foundation …"). While formatting its own new files it ran `pnpm exec prettier --write .` at the repository root.
- Incorrect suggestion/code: a repo-wide formatting command with no ignore entries for the pre-existing specification pack, so Prettier rewrote docs/01–10, AGENTS.md, CLAUDE.md and START-HERE.md.
- Why it was wrong: the workflow rules say to avoid overwriting unrelated work. The spec pack is authored input, not generated output, and reformatting it would have mixed unrelated churn into the Phase 2 diff.
- Test or review that caught it: `git status --short` immediately afterwards listed 13 modified spec files that the task never meant to touch.
- Correction and relevant commit: restored them with `git checkout -- docs AGENTS.md CLAUDE.md START-HERE.md` and added those paths to `.prettierignore`, so `pnpm format` and the CI `format:check` cannot touch them. Commit pending user review (nothing committed yet).
- Actual verification result: `git status` afterwards showed only new Phase 2 files and the intended doc amendments; `pnpm format:check` passes with the spec files excluded.

Second, smaller incident found in a code review of the same phase: docs/02 claimed "integration test proves concurrent runs fail without [the advisory lock]". That had been checked only manually, by temporarily removing the lock. The claim was reworded to describe the manual check. A test now also checks that waiting for the lock is bounded.

Potential review targets (not actual mistakes): retrieval filter after global nearest-neighbor search; incorrect RLS test using superuser; deleting document but retaining generated history; citation IDs invented by model; worker resurrecting deleted document; mismatched PDF page number. Record only an incident you actually observed and fixed.

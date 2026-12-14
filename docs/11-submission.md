# Submission checklist and demo script

## Checklist

- [x] Repository with genuine, incremental, owner-authorized commit history (one commit per phase).
- [x] One-command startup after configuring `.env`: `docker compose up --build --wait` (verified from a fresh clone, 2026-12-13).
- [x] No secrets tracked: `.env` git-ignored; Gitleaks clean on the tree and history; CI runs Gitleaks.
- [x] README: product, screenshots, quick start, environment, architecture, RAG pipeline, lifecycle, security, tests, trade-offs, limitations, exclusions, deployment.
- [x] AI rules (AGENTS.md / CLAUDE.md) and real AI mistakes with their regression tests (docs/10, "Selected AI mistakes").
- [x] Local verification: format, lint, typecheck, unit, integration, build, audit, Compose smoke tests, Playwright (see README "Final verification").
- [ ] **Live OpenAI evaluation** (`npm run eval:live -w @doclens/api` with the OpenAI settings): not run, the account had no credits. A local Ollama evaluation was run (README "Evaluation results"); other providers can be evaluated with the same command (README "AI providers"). Release blocker; record the actual results in the README when run.
- [x] **GitHub Actions run:** passed on `a7cb199` and `b8efdbe` (secret scan; lint, typecheck, tests, build; Compose and browser end-to-end).
- [x] README run instructions followed on a fresh clone (Quick start, stub stack, host development); a missing Prisma client generation step in `dev:api`/`dev:worker` was found and fixed.
- [ ] Demo video recorded (script below). Use a throwaway account and the synthetic fixtures in `tests/e2e/fixtures/`; never show `.env` or an API key on screen.
- [ ] No hosted deployment (optional): see README "Deployment".

## Demo script (about 6 minutes)

Preparation: `docker compose up --build --wait` with a real key (or `-f compose.e2e.yaml` for the stub, and say so on camera). Have `tests/e2e/fixtures/policy.pdf` and `policy-v2.pdf` ready. Close any terminal showing `.env`.

1. **Sign up and sign in (0:00–0:30).** Create an account (password guidance, show/hide). Mention: HttpOnly session cookie, Argon2id, Origin-checked requests.
2. **Upload and ingestion (0:30–1:15).** Documents → Upload PDF → drop `policy.pdf`. Point out real upload progress, then "Processing" → "Ready", version v1, 3 pages. Mention: the worker extracts per page, chunks and embeds; the version only becomes active after full processing.
3. **Library (1:15–1:35).** Row menu: Preview (page navigation, zoom), Start conversation, Upload replacement, Delete. Usage against quotas.
4. **Grounded question (1:35–2:20).** Start conversation (scope shows "policy"). Ask "What is the annual limit for inpatient expenses?". Show the answer with citation [1].
5. **Citation inspection and PDF page (2:20–2:50).** The source panel: document, version 1, page 2, exact stored text. "Open page 2" shows the real page. Mention: quotes are checked against the stored text and citations are built by the server.
6. **Unsupported question (2:50–3:10).** Ask "What is the dental coverage limit for orthodontic treatment?" → "Not found in the selected documents", no sources.
7. **Replacement (3:10–4:00).** Documents → Upload replacement → read the dialog (old version keeps answering; conversations using it are deleted; failure changes nothing) → upload `policy-v2.pdf`. When v2 is ready, the earlier conversation is gone. Ask the same question again: 75,000 dollars, cited from version 2.
8. **Deletion (4:00–4:30).** Delete the document; the dialog explains it also deletes every conversation that used it. The library and conversation list are empty.
9. **Architectural decision (4:30–6:00): transactional document lifecycle consistency.**
   - Retrieval is scoped by owner and *active* version inside SQL, before ranking.
   - Every passage shown to the model is recorded as a dependency of the answer.
   - At the final commit the API takes the owner's lifecycle lock and re-checks that those versions are still active; otherwise it returns 409 and stores nothing. Publication and deletion take the same lock and delete dependent conversations.
   - Result: obsolete or deleted content can never be used to persist a new answer, and stored history never cites content that no longer exists.
   - **Trade-off:** replacing a document deletes conversation history that used it. Keeping history would need versioned, read-only snapshots of evidence (more storage, and deleted content would survive deletion). For a tool whose promise is "every answer is backed by your current documents", losing history was the more honest choice, and the UI says so before the user confirms.
   - Close with the honest limits: provenance validation is not entailment, and live-model quality must be measured with `npm run eval:live`.

# DocLens

Grounded question answering over your own PDF documents. **Status: Phase 6 (frontend).** Sign-up and
sign-in, an overview, the document library (upload, processing status, preview, replace, retry,
delete), conversations (rename, delete, history) and grounded answers with an evidence inspector
and authenticated PDF viewer work end to end in the browser; see
[docs/09-implementation-plan.md](docs/09-implementation-plan.md).

## What exists today

| Piece                              | Location                                                                     | Notes                                                                                                                                                                              |
| ---------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web (Next.js App Router, Tailwind) | `apps/web`                                                                   | Sign-in, document library, chat with evidence inspector and PDF page viewer; nonce-based CSP; same-origin proxy at `/api/v1/*` → API                                               |
| API (Express 5)                    | `apps/api/src/server.ts`                                                     | Health, auth, Origin-based CSRF check, rate limits, request ids, central errors, redacted JSON logs                                                                                |
| Documents                          | `apps/api/src/modules/documents`                                             | Upload, list, preview, replace, retry, discard, hard delete; quotas, upload deadlines and admission control                                                                        |
| Ingestion worker                   | `apps/api/src/workers/ingestion-worker.ts`, `apps/api/src/modules/ingestion` | Separate container as `doclens_worker`: leased PostgreSQL job queue, PDF.js extraction in worker threads, token-aware chunking, OpenAI embeddings, fenced atomic publication       |
| Conversations / RAG                | `apps/api/src/modules/conversations`, `apps/api/src/modules/rag`             | Hybrid retrieval (pgvector + full-text, RRF) over the selected active versions, structured generation, server-side citation validation, lifecycle-safe commit, idempotency, limits |
| Schema + migrations (Prisma)       | `apps/api/prisma`                                                            | All tables, pgvector(1536), FTS, composite ownership keys, roles, RLS, SECURITY DEFINER auth and queue functions                                                                   |
| Shared contracts (Zod)             | `packages/contracts`                                                         | Error envelope, health, auth, documents and conversations schemas                                                                                                                  |
| Database                           | `compose.yaml` (`pgvector/pgvector:1.0.0-pg18`)                              | Not published to the host                                                                                                                                                          |

Architecture and decisions: [docs/02](docs/02-architecture.md), database and roles:
[docs/03](docs/03-database-design.md), API: [docs/04](docs/04-api-contracts.md), security:
[docs/06](docs/06-security.md) (each has "Phase N amendments" sections).

## Run with Docker Compose

Requires Docker with Compose v2.

```sh
cp .env.example .env
# Fill POSTGRES_PASSWORD, APP_DB_PASSWORD and WORKER_DB_PASSWORD, e.g. each with: openssl rand -hex 24
docker compose up --build --wait
curl http://127.0.0.1:3000/api/v1/health/ready   # {"status":"ok","checks":{"database":"ok"}}
```

Open http://localhost:3000 (it must match `WEB_ORIGIN`). Only the web container is published, on
loopback. The one-off `migrate` service applies migrations as the owner role and enables the
restricted `doclens_app`/`doclens_worker` logins; API and worker connect only as those roles.
Stop with `docker compose down` (add `--volumes` to delete the database).

**AI providers / external processing:** set `OPENAI_API_KEY` (and `GENERATION_MODEL`, a chat
model with structured-output support) in `.env`. The worker then sends extracted document text to
OpenAI (or `OPENAI_BASE_URL`) for embeddings, and the API sends questions and up to 8 document
excerpts per question for answer generation; the provider's retention policy applies. Without a
key the stack still starts, but uploads stay `processing` and asking returns 503. To try the
full pipeline without a key, use the test-only stub:

```sh
docker compose -f compose.yaml -f compose.e2e.yaml up --build --wait
tests/e2e/upload-smoke.sh tests/e2e/fixtures/policy.pdf   # signup → upload → ready → preview → replace → delete
tests/e2e/ask-smoke.sh tests/e2e/fixtures/policy.pdf      # upload → grounded answer with citation → replay → delete
```

The stub's "model" is a naive keyword matcher for wiring checks only; real answer quality needs
a real provider (`npm run eval:live -w @doclens/api`).

Try the API through the web proxy (unsafe requests need the `Origin` header):

```sh
curl -c jar -H 'Origin: http://localhost:3000' -H 'Content-Type: application/json' \
  -d '{"email":"me@example.test","password":"correct horse battery staple"}' \
  http://127.0.0.1:3000/api/v1/auth/signup
curl -b jar http://127.0.0.1:3000/api/v1/auth/me
curl -b jar -H 'Origin: http://localhost:3000' -F 'file=@tests/e2e/fixtures/policy.pdf' \
  http://127.0.0.1:3000/api/v1/documents
```

## Develop on the host

Requires Node 26.13+ with its bundled npm (11.20+).

```sh
npm ci
cp .env.example .env            # fill the passwords, then uncomment MIGRATION_DATABASE_URL,
                                # DATABASE_URL and WEB_ORIGIN (host section) with matching values
docker compose -f compose.yaml -f compose.dev.yaml up -d db   # database on 127.0.0.1:5432
npm run db:migrate -w @doclens/api
echo 'API_INTERNAL_URL=http://localhost:4000' > apps/web/.env.local
npm run dev:api                 # API on :4000
npm run dev:web                 # web on :3000 (separate terminal)
npm run dev:worker              # optional; needs DATABASE_URL for doclens_worker
```

The web `dev`/`start` scripts and the Docker image all load `apps/web/preload.ts`, which records
the real client IP; `.env.example` sets `TRUST_PROXY_HOPS=1` because the host API sits behind
the web proxy. Logs are JSON; pipe through `npx pino-pretty`.

## Scripts

| Command                             | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run lint`                      | Generates the Prisma client, then ESLint (strict type-checked; Next.js, React hooks and jsx-a11y rules for the web app)                                                                                                                                                                                                                                                                                                                                     |
| `npm run format:check`              | Prettier                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `npm run typecheck`                 | `tsc --noEmit` in every workspace                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `npm test`                          | Unit tests (no database)                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `npm run test:integration`          | API integration tests against real PostgreSQL + pgvector. By default they start their own throwaway `pgvector/pgvector:1.0.0-pg18` container (needs Docker) and remove it afterwards. To use an existing **disposable** cluster instead, set `TEST_DATABASE_URL` (privileged URL) and `TEST_DATABASE_DISPOSABLE=true`; the tests refuse clusters that contain other databases, because they reset the cluster-wide `doclens_app`/`doclens_worker` passwords |
| `npm run test:e2e`                  | Playwright browser tests (1440, 1024 and 390 px; axe accessibility; CSP) against a running stack at `http://localhost:3000` started with `compose.e2e.yaml` (first run `npx playwright install chromium`). `CAPTURE_SCREENSHOTS=1` also writes review screenshots to `docs/screenshots/`                                                                                                                                                                    |
| `npm run eval:live -w @doclens/api` | Opt-in RAG evaluation against real OpenAI with synthetic documents (needs `OPENAI_API_KEY`, `GENERATION_MODEL`; skipped otherwise)                                                                                                                                                                                                                                                                                                                          |
| `npm run build`                     | Builds contracts, API (incl. Prisma client) and web                                                                                                                                                                                                                                                                                                                                                                                                         |

## Verification (2026-12-13, Linux, Node 26.13.1, Docker 29.9)

Actually run locally for Phase 6, after a clean `npm ci`:

- `npm run format:check`, `lint`, `typecheck`, `build`; `npm audit` (0 vulnerabilities); Gitleaks
  on the staged tree and history: all passed.
- `npm test`: 244 passed (contracts 10, API 176, web 58).
- `npm run test:integration` (self-provisioned pgvector container): 188/188 passed, including
  conversations (including rename), retrieval scope, citation validation, injection cases, lifecycle races at commit,
  idempotency, cancellation, deadline, limits and log hygiene.
- **Mocked RAG evaluation** (real pipeline, heuristic stand-in model): 8/8 cases passed (see
  `apps/api/reports/rag-eval-mocked.md` after running). This checks retrieval, scope, validation
  and storage, not answer quality.
- **Live provider evaluation: not run** (no OpenAI API key available); `npm run eval:live` reports
  8 skipped.
- Fresh `docker compose -f compose.yaml -f compose.e2e.yaml up --build --wait`: all healthy; no
  migration secrets in api/worker; `upload-smoke.sh`, `ask-smoke.sh` (grounded answer with a
  citation to page 2, idempotent replay, dependent conversation removed on document delete) and
  `oversize-check.sh` passed through the web proxy; no document text in logs; worker exits 0.
  Without a provider key the stack starts and asking returns 503 immediately.

- `npm run test:e2e` (Playwright, Chromium) against the fresh Compose e2e stack: 17/17 passed —
  sign-up validation and password reveal, protected routes and return-to, unsafe `next` targets,
  failed sign-out, session expiry, cross-account cache isolation, failed processing with retry,
  the full upload → preview → ask → citation → page → follow-up → retry with the same
  Idempotency-Key → rename → replace → delete workflow (no CSP violations), abstention, a
  conversation removed while open, axe WCAG 2.1 AA checks, keyboard use, CSP and cache headers,
  and 1024 px / 390 px layouts without horizontal overflow. Screenshots: `docs/screenshots/`.

The GitHub Actions workflow has not run yet; it will on the first push.

## Known limitations

- Building the web app (`npm run build`, the Docker `web-build` stage, CI) downloads the Geist font
  from Google Fonts once via `next/font/google`; the font is then self-hosted, so browsers never
  contact Google. Offline or egress-restricted builds need network access to
  `fonts.googleapis.com`/`fonts.gstatic.com`.
- Rate-limit counters are in memory per API process (see docs/06 Phase 3 amendments).
- Signup reveals whether an email is registered (409); there is no email verification or
  password reset.
- Citation validation proves that quotes exist in the cited chunks and share words/numbers with
  each claim; it does not prove entailment. A model can still misread evidence.
- No live-model evaluation has been run yet; answer quality with a real model is unmeasured.
- PDF extraction is heuristic: two-cell tables, complex multi-column pages mixed with tables,
  rotated text and scanned pages (no OCR) are not reliably interpreted; warnings say so.
- PDFs are stored in PostgreSQL and buffered in API memory during upload (MVP trade-off).
- Deleting a document cannot remove copies in database backups/WAL, data already sent to the
  embedding provider, or files users downloaded (docs/06 Phase 4 amendments).

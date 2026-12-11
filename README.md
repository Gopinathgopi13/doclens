# DocLens

Grounded question answering over your own PDF documents. **Status: Phase 4 (document management
and ingestion).** Accounts, sessions, PDF upload/replace/delete and background ingestion
(extraction, chunking, embeddings, atomic publication) work end to end through the API.
Retrieval, question answering and the real UI are not implemented yet; see
[docs/09-implementation-plan.md](docs/09-implementation-plan.md).

## What exists today

| Piece                              | Location                                        | Notes                                                                                                                  |
| ---------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Web (Next.js App Router, Tailwind) | `apps/web`                                      | Minimal page; same-origin proxy at `/api/v1/*` → API; socket-level `X-Forwarded-For` handling                          |
| API (Express 5)                    | `apps/api/src/server.ts`                        | Health, auth (`/api/v1/auth/*`), Origin-based CSRF check, rate limits, request ids, central errors, redacted JSON logs |
| Worker                             | `apps/api/src/workers/ingestion-worker.ts`      | Separate container as `doclens_worker`; lifecycle only, no job processing yet                                          |
| Schema + migrations (Prisma)       | `apps/api/prisma`                               | All tables, pgvector(1536), FTS, composite ownership keys, roles, RLS, auth functions                                  |
| Shared contracts (Zod)             | `packages/contracts`                            | Error envelope, health and auth schemas                                                                                |
| Database                           | `compose.yaml` (`pgvector/pgvector:1.0.0-pg18`) | Not published to the host                                                                                              |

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

**Embeddings / external processing:** set `OPENAI_API_KEY` in `.env` for the worker to ingest
documents. Extracted document text is then sent to OpenAI (or the endpoint in `OPENAI_BASE_URL`)
and is subject to that provider's retention policy. Without a key the stack still starts, but
uploads stay `processing`. To try the full pipeline without a key, use the test-only stub:

```sh
docker compose -f compose.yaml -f compose.e2e.yaml up --build --wait
tests/e2e/upload-smoke.sh tests/e2e/fixtures/policy.pdf   # signup → upload → ready → preview → replace → delete
```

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

| Command                    | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run lint`             | Generates the Prisma client, then ESLint (strict type-checked; Next.js, React hooks and jsx-a11y rules for the web app)                                                                                                                                                                                                                                                                                                                                     |
| `npm run format:check`     | Prettier                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `npm run typecheck`        | `tsc --noEmit` in every workspace                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `npm test`                 | Unit tests (no database)                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `npm run test:integration` | API integration tests against real PostgreSQL + pgvector. By default they start their own throwaway `pgvector/pgvector:1.0.0-pg18` container (needs Docker) and remove it afterwards. To use an existing **disposable** cluster instead, set `TEST_DATABASE_URL` (privileged URL) and `TEST_DATABASE_DISPOSABLE=true`; the tests refuse clusters that contain other databases, because they reset the cluster-wide `doclens_app`/`doclens_worker` passwords |
| `npm run build`            | Builds contracts, API (incl. Prisma client) and web                                                                                                                                                                                                                                                                                                                                                                                                         |

## Verification (2026-12-11, Linux, Node 26.13.1, Docker 29.9)

Actually run locally for Phase 4:

- `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm run build`: passed.
- `npm test`: 153 passed (contracts 10, API 127, web 16), including real PDF.js extraction of the
  synthetic fixtures, chunking and the embedding provider against a mocked `fetch`.
- `npm run test:integration` (self-provisioned `pgvector/pgvector:1.0.0-pg18` container): 145/145
  passed (schema, RLS and privileges as the real runtime roles, auth, documents API, worker queue,
  leases, retries, replacement, deletion races).
- Fresh `docker compose -f compose.yaml -f compose.e2e.yaml up --build --wait`: all services
  healthy; `tests/e2e/upload-smoke.sh` passed through the web proxy (upload → ready → preview
  bytes identical → replacement ready → delete → preview 404); `tests/e2e/oversize-check.sh`:
  oversized uploads return 413 through the proxy (Content-Length and chunked, repeated); a 20 MB
  upload throttled to ~50 s is not cut off by the proxy's 30 s response timeout; invalid PDF
  422; foreign Origin 403; worker logs contain no document text; worker exits 0 on SIGTERM.
- **Not verified:** a live OpenAI embedding call (no API key was available). The OpenAI client
  was tested only against mocked responses and the OpenAI-compatible stub.

The GitHub Actions workflow (secret scan; verify incl. integration tests; Compose health, auth
smoke and upload pipeline) has not run yet; it will on the first push.

## Known limitations

- Rate-limit counters are in memory per API process (see docs/06 Phase 3 amendments).
- Signup reveals whether an email is registered (409); there is no email verification or
  password reset.
- No CSP yet (Phase 6). No retrieval, chat or UI yet (Phases 5–6).
- PDF extraction is heuristic: two-cell tables, complex multi-column pages mixed with tables,
  rotated text and scanned pages (no OCR) are not reliably interpreted; warnings say so.
- PDFs are stored in PostgreSQL and buffered in API memory during upload (MVP trade-off).
- Deleting a document cannot remove copies in database backups/WAL, data already sent to the
  embedding provider, or files users downloaded (docs/06 Phase 4 amendments).

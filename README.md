# DocLens

Grounded question answering over your own PDF documents. **Status: Phase 2 (project foundation)
only.** Sign-up, document upload, retrieval and chat are not implemented yet; see
[docs/09-implementation-plan.md](docs/09-implementation-plan.md).

## What exists today

| Piece                              | Location                                         | Notes                                                             |
| ---------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------- |
| Web (Next.js App Router, Tailwind) | `apps/web`                                       | Minimal page; same-origin proxy at `/api/v1/*` → API              |
| API (Express 5)                    | `apps/api/src/server.ts`                         | Health endpoints, request ids, central errors, redacted JSON logs |
| Worker                             | `apps/api/src/workers/ingestion-worker.ts`       | Separate process/container; lifecycle only, no job processing yet |
| Migrations                         | `apps/api/drizzle`, `apps/api/src/db/migrate.ts` | Enables pgvector; runs once before API/worker start               |
| Shared contracts (Zod)             | `packages/contracts`                             | Error envelope and health schemas                                 |
| Database                           | `compose.yaml` (`pgvector/pgvector:1.0.0-pg18`)  | Not published to the host                                         |

Architecture and decisions: [docs/02-architecture.md](docs/02-architecture.md) (including the
"Phase 2 amendments" section).

## Run with Docker Compose

Requires Docker with Compose v2.

```sh
cp .env.example .env
# set POSTGRES_PASSWORD in .env, e.g. to the output of: openssl rand -hex 24
docker compose up --build --wait
curl http://127.0.0.1:3000/api/v1/health/ready   # {"status":"ok","checks":{"database":"ok"}}
```

Open http://127.0.0.1:3000. Only the web container is published, on loopback. Stop with
`docker compose down` (add `--volumes` to delete the database).

## Develop on the host

Requires Node 26.13+ with its bundled npm (11.20+).

```sh
npm ci
cp .env.example .env            # set POSTGRES_PASSWORD, then uncomment DATABASE_URL and
                                # MIGRATION_DATABASE_URL with the same password
docker compose -f compose.yaml -f compose.dev.yaml up -d db   # database on 127.0.0.1:5432
npm run db:migrate -w @doclens/api
echo 'API_INTERNAL_URL=http://localhost:4000' > apps/web/.env.local
npm run dev:api                 # API on :4000
npm run dev:web                 # web on :3000 (separate terminal)
npm run dev:worker              # optional, separate terminal
```

Logs are JSON; pipe through `npx pino-pretty` for readable output.

## Scripts

| Command                | Does                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run lint`         | ESLint (strict type-checked; Next.js, React hooks and jsx-a11y rules for the web app)                                                                                                |
| `npm run format:check` | Prettier                                                                                                                                                                             |
| `npm run typecheck`    | `tsc --noEmit` in every workspace                                                                                                                                                    |
| `npm test`             | Vitest in every workspace. DB integration tests run only when `TEST_DATABASE_URL` points at a disposable pgvector database (CI provides one); otherwise they are reported as skipped |
| `npm run build`        | Builds contracts, API and web, in that order                                                                                                                                         |

## Verification (2026-12-11, Linux, Node 26.13.1, Docker 29.9)

Actually run locally for this phase:

- `npm ci`, `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm run build`: passed.
- `npm test`: 36 passed, 5 skipped (DB integration without `TEST_DATABASE_URL`).
- `TEST_DATABASE_URL=… npm test -w @doclens/api` against a throwaway pgvector container:
  28/28 passed, including concurrent migration runs and a bounded wait for the migration lock.
- `docker compose config --quiet`: fails without `POSTGRES_PASSWORD`, passes with it.
- `docker compose build --no-cache` then `docker compose up --wait`: db, api and web healthy; migrate exited 0; worker running.
  Through the web proxy: live 200, ready 200; ready 503 with the database stopped and 200 after
  restart; 502 `SERVICE_UNAVAILABLE` with the API stopped. API and worker exited 0 on SIGTERM.

The GitHub Actions workflow (`.github/workflows/ci.yml`: secret scan, verify, Compose health) has not run yet; it will on the first push. Gitleaks was run locally on the staged changes and history: no leaks.

## Known limitations of this phase

- The application database user is the bootstrap superuser. Restricted runtime roles and RLS
  arrive with the schema in Phase 3.
- No authentication, CSRF origin checks, rate limiting or CSP yet (Phases 3 and 6).
- External processing disclosure: no AI provider is called yet.

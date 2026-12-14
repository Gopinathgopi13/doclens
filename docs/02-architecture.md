# Architecture

## Decisions
- Modular Express monolith + separate worker process from the same API package; Next.js web; TypeScript strict throughout. pnpm workspaces; pin actual tested versions and commit lockfile. Use Docker Compose, not microservices or Kubernetes.
- PostgreSQL + pgvector + full-text search. Drizzle for migrations and typed queries, parameterized SQL for retrieval. Store bounded original PDF bytes in PostgreSQL for transactional lifecycle and a simple local deployment; document storage/scaling trade-off. No external object store in MVP.
- OpenAI-compatible provider interface for embeddings and answer generation; default OpenAI text-embedding-3-small at 1536 dimensions (amended: any model and length, re-indexed in the background on change) and an explicitly configured generation model. Secrets server-only. Provider receives necessary user content; disclose this and actual configured provider retention policies, never promise absolute confidentiality.
- PDF.js (pdfjs-dist) page-wise extraction with coordinates; deterministic layout reconstruction and test fixtures. No OCR claims. Validate library compatibility during setup.
- Same-origin web API proxy to Express; browser uses secure session cookies. No bearer secrets in localStorage. Production requires HTTPS.
- Durable PostgreSQL ingestion jobs with leases, retries and fencing; no Redis required. Worker reads staged PDF, extracts chunks, calls embedding provider, and commits version publication atomically.

```mermaid
flowchart TD
 W[Next.js web] --> A[Express API]
 A --> P[(PostgreSQL + pgvector)]
 P --> J[Ingestion worker]
 J --> P
 J --> E[Embedding provider]
 A --> E
 A --> L[Answer model]
```

## Code boundaries
```
apps/web/src/{app,features,components,lib}
apps/api/src/{modules,db,config,middleware,infrastructure,workers}
packages/contracts/src/
docs/
tests/e2e/
```
API modules: auth, documents, ingestion, retrieval, conversations. Route -> validation/auth -> service -> repository. Use dependency injection via constructors/functions where it aids tests, not a framework for its own sake. Provider adapters implement narrow interfaces. Shared Zod contracts define API boundaries; never import DB models in frontend. Central error mapping and request IDs; structured redacted logging. Use TanStack Query for client server state, React Hook Form + Zod for forms, shadcn/Radix primitives as needed (not an app template).

## Operating model
One web container, API container, worker container, database container and a one-off migration service. Startup waits for DB health and successful migrations. Expose web only to host by default; private service networking. API readiness verifies DB; worker heartbeat/lease recovery. Graceful shutdown, bounded timeouts and resource limits. CI: install frozen lockfile, lint, typecheck, unit/integration tests, build. No live AI keys in default CI; use fake provider plus separate opt-in live smoke tests.

## Phase 2 amendments (implemented foundation)
- Toolchain pinned to versions verified together on 2026-12-11: Node 26.15 (Docker) / 26.13+ (host), npm 11.20+, TypeScript 6.0.3, Next.js 16.5.1, React 19.3, Tailwind 4.3, Express 5.3, Zod 4.6, Vitest 5.1, ESLint 10.16.
- Package manager: npm workspaces instead of the pnpm workspaces stated above (changed at the project owner's request on 2026-12-11). Workspaces are listed in dependency order in the root `package.json` because `npm run <script> --workspaces` runs them in that order. `package-lock.json` is committed and CI/Docker use `npm ci`. Install scripts are allowlisted via `allowScripts` (currently only esbuild, used by tsx). The API image installs production dependencies of the API workspace only (`npm ci --omit=dev --workspace @doclens/api`). Trade-off accepted: npm hoists packages, so an undeclared import can resolve locally; lint, typecheck and the Docker build (which installs only declared API production dependencies) are the guard.
- TypeScript 6.0 rather than 7.0: typescript-eslint and eslint-config-next support `typescript <6.1`. Revisit when lint tooling supports 7.x.
- ESLint 10 rather than 9: 9.x is deprecated upstream. eslint-config-next's React/import/jsx-a11y plugins still declare peer ranges up to ESLint 9 ; root `package.json` `overrides` map their `eslint` peer to the installed ESLint 10 so npm can resolve the tree. The rules load and run on ESLint 10 in this repo. If a rule breaks, pin ESLint 9 temporarily and record it here.
- ~~Migrations: drizzle-orm migrator with a custom advisory lock~~ — superseded in Phase 3 by Prisma (see below).
- Migrations use `MIGRATION_DATABASE_URL`, the API and worker use `DATABASE_URL`. In Phase 2 both point at the bootstrap superuser; Phase 3 introduces the restricted runtime role and changes only `DATABASE_URL`.
- Same-origin proxy is a Next.js route handler (`/api/v1/*`) rather than `rewrites`, because rewrites are fixed at build time while `API_INTERNAL_URL` is runtime configuration. It forwards an allowlist of request headers, streams bodies, preserves multiple `Set-Cookie` headers, propagates `x-request-id`, and refuses paths that resolve outside `/api/v1/`.
- Worker container runs the same image as the API with a different command. In Phase 2 it only validates config, checks database connectivity and shuts down gracefully; job processing arrives in Phase 4.
- Dependency warnings (reviewed 2026-12-11): `npm ci` reports no peer, deprecation or audit warnings. The only non-official combination is ESLint 10 with eslint-plugin-react 7.37.5, eslint-plugin-import 2.32.0 and eslint-plugin-jsx-a11y 6.10.2 (declared peers end at ESLint 9; no stable releases supporting 10 exist yet). The officially supported alternative, ESLint 9, is marked "no longer supported" upstream, so the `overrides` stay until those plugins publish ESLint 10 support.
- CI secret scanning: a `secrets` job runs Gitleaks v8.30.1 (container image pinned by digest) over the full Git history and fails on any finding.

## Phase 3 amendments (database and authentication)
- ORM and migrations: Prisma 7.10.1 (`prisma-client` generator, `@prisma/adapter-pg` on the shared `pg` pool) replaces Drizzle at the project owner's request. 7.10.1 is the latest stable release; npm's `latest` tag currently points at 8.0.0-rc.42, a release candidate, which is not used. `prisma migrate deploy` applies `apps/api/prisma/migrations` (Prisma takes its own advisory lock, so the custom lock was removed). Prisma models tables, keys and indexes; hand-written SQL in the migrations adds what it cannot express (pgvector, CHECK constraints, the generated `tsvector` column, deferrable dependency FKs, roles, grants, RLS policies, SECURITY DEFINER functions). An integration test runs `prisma migrate diff --exit-code` so migrations and `schema.prisma` cannot drift.
- `npm audit` flagged `effect@3.20.0` (ReDoS, high) pulled in by the Prisma CLI's config loader; a root `overrides` entry pins the patched `effect@3.22.6` (same major). `npm audit` is clean.
- Password hashing uses Node's built-in `crypto.argon2` (Argon2id, OWASP parameters), so no native hashing dependency is needed.
- The Compose `migrate` service is its own image target (it needs the Prisma CLI, a dev dependency); the API image keeps production dependencies only.
- Client IP: Next.js keeps a client-supplied `X-Forwarded-For`, so the web container appends the real TCP peer through Node's `http.server.request.start` diagnostics channel (`apps/web/preload.ts`), and the API trusts exactly `TRUST_PROXY_HOPS` hops. Details in docs/06 amendments.

## Phase 4 amendments (documents and ingestion)
- Libraries: `pdfjs-dist` 6.5 (legacy Node build; PDF.js 6 no longer evaluates document code, so the former `isEvalSupported` switch no longer exists), `gpt-tokenizer` (cl100k_base, the tokenizer of text-embedding-3-*), `busboy` for streaming multipart parsing. The OpenAI provider uses plain `fetch` rather than the SDK.
- PDF parsing (upload-time inspection in the API and full extraction in the worker) runs in a `worker_threads` thread with a V8 heap cap and a hard timeout, so a hostile or pathological PDF cannot block the event loop or exhaust process memory.
- The worker container runs the same image with `node dist/workers/ingestion-worker.js`; concurrency 2 by default. Without `OPENAI_API_KEY` it starts but claims nothing, so a fresh Compose stack still boots without secrets.
- `compose.e2e.yaml` (service `openai-stub`) + `tests/e2e/openai-stub.mts` (both named `embedding-stub` in Phase 4) provide a deterministic, OpenAI-compatible stub for end-to-end checks (CI and local): embeddings, and since Phase 5 a naive extractive `/v1/chat/completions`. It is test-only and not part of `compose.yaml`.
- API container memory limit raised to 1 GiB: uploads are buffered (≤ 25 MiB each) and the driver hex-encodes `bytea`. Storing PDFs in PostgreSQL remains the MVP trade-off from Phase 1.

## Phase 5 amendments (RAG and conversations)
- New API modules: `rag` (retrieval, fusion, evidence/prompt construction, generation provider, citation validation, orchestration) and `conversations` (HTTP, service, repository). The API now calls the embedding provider (query embeddings) and the generation provider; both use plain `fetch` with timeouts and bounded retries. No SDKs, no tools/function calling.
- Generation: OpenAI Chat Completions with strict JSON-schema structured output and temperature 0. The model is explicitly configured (`GENERATION_MODEL`); without it or `OPENAI_API_KEY`, asking returns 503 quickly. Answers are returned complete after validation; no token streaming.
- Timeouts are layered: provider calls 10 s (query embedding) / 25 s (generation, one transient retry) < `CHAT_DEADLINE_MS` 60 s (whole answer, enforced with an AbortSignal) < web proxy `API_PROXY_TIMEOUT_MS` 120 s (measured after the request body is forwarded); the API's worst case per answer is the 60 s deadline plus up to 30 s of commit lock wait. The two settings live in different services, so their ordering is documented, not validated.
- The e2e stub (`tests/e2e/openai-stub.mts`, test-only) also serves `/v1/chat/completions` with a naive extractive answer so the full upload → answer path can be checked in Compose/CI.

### Request deadlines across services (Phase 5)
| Path | Bound | Where |
|---|---|---|
| Browser → web proxy → API, any request | Proxy waits at most `API_PROXY_TIMEOUT_MS` (120 s) for API response headers, counted from when the request body has been fully forwarded; a slow body transfer is never cut off by it | `apps/web/src/lib/api-proxy.ts` |
| Upload body | Idle 30 s (`DOC_UPLOAD_IDLE_TIMEOUT_MS`), absolute 5 min (`DOC_UPLOAD_DEADLINE_MS`) → 408; Node request timeout = deadline + 60 s | API |
| Upload validation | PDF inspection thread 15 s; upload DB transaction 30 s | API |
| Question → answer | Whole answer `CHAT_DEADLINE_MS` (60 s) → 504: query embedding 10 s (+1 retry), retrieval transaction 10 s, generation 25 s per call (+1 transient retry, +1 validation retry), all cancelled on client disconnect | API |
| Answer commit | Transaction up to 30 s (may wait for the owner lock behind a publication) → 503 on timeout | API |
| Worst case per answer | ≈ 60 s + 30 s = 90 s < 120 s proxy timeout | Documented ordering (different services, not machine-validated) |
| Ingestion job | Job 10 min, extraction thread 120 s, embedding requests 30 s (+3 retries), publish transaction 120 s, lease 60 s renewed every 20 s | Worker |

## Post-release amendment (generic AI providers, owner request 2026-12-13)

- Embeddings and generation are configured separately (`EMBEDDING_API_KEY`/`EMBEDDING_BASE_URL`, `GENERATION_API_KEY`/`GENERATION_BASE_URL`), each falling back to the shared `OPENAI_API_KEY`/`OPENAI_BASE_URL`, so existing configurations keep working. Both still use the OpenAI-compatible HTTP API, which OpenAI, Anthropic (compatibility endpoint), Gemini, Ollama, vLLM and others offer; no vendor SDK was added.
- Embedding model changes no longer require re-uploading (migration `20261213000000_reembedding`). `document_chunks.embedding` is an unconstrained `vector` (no ANN index exists, so no fixed width is needed); versions record model and length, and retrieval compares only versions matching the configured pair, re-checked inside the vector query. When idle, the worker calls `ingestion_enqueue_reembed` (SECURITY DEFINER, owned by `doclens_queue`, which may now read version/document ids and embedding provenance across owners, never content) to queue `reembed` jobs for active versions recorded with another model or length. A `reembed` job embeds the stored chunk text and, fenced like publication (lifecycle locks, lease token, still the active version), replaces every chunk vector and the version's provenance in one transaction; chunk ids and text, conversations and citations are untouched, so no history needs invalidating. A failed re-embedding leaves the version ready with its old vectors; failed jobs are retried only when the configuration changes. The worker may update only `document_chunks.embedding`. `EMBEDDING_SEND_DIMENSIONS=false` omits the parameter for models that reject it. `GENERATION_MAX_TOKENS_FIELD` selects `max_completion_tokens` or `max_tokens`.
- The production plain-HTTP rule applies to every provider URL; with `OPENAI_ALLOW_INSECURE_BASE_URL=true` it also admits `host.docker.internal` (a local model server reached from Compose, which now maps that name on Linux).

# Architecture

## Decisions
- Modular Express monolith + separate worker process from the same API package; Next.js web; TypeScript strict throughout. pnpm workspaces; pin actual tested versions and commit lockfile. Use Docker Compose, not microservices or Kubernetes.
- PostgreSQL + pgvector + full-text search. Drizzle for migrations and typed queries, parameterized SQL for retrieval. Store bounded original PDF bytes in PostgreSQL for transactional lifecycle and a simple local deployment; document storage/scaling trade-off. No external object store in MVP.
- OpenAI-compatible provider interface for embeddings and answer generation; default OpenAI text-embedding-3-small at 1536 dimensions and an explicitly configured generation model. Secrets server-only. Provider receives necessary user content; disclose this and actual configured provider retention policies, never promise absolute confidentiality.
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

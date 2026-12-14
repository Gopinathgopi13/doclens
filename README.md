# DocLens

DocLens answers questions about your own PDF documents and shows where every answer comes from.
You upload PDFs, choose which documents a question may use, and get an answer in which every
claim cites an exact passage and page that you can open in the original PDF. When the selected
documents do not support an answer, DocLens says so instead of guessing.

It is a 48-hour take-home built from scratch in TypeScript: a Next.js + Tailwind frontend, an
Express API, a separate ingestion worker, PostgreSQL with pgvector, Prisma migrations, npm
workspaces and Docker Compose.

> **Release status (2026-12-14): not production-ready.** The checks in
> [Final verification](#final-verification) pass locally and in GitHub Actions, using a
> **test-only provider stub** for embeddings and answers. Answer quality with a strong hosted model
> is **unmeasured** (the OpenAI account had no credits); this is the main outstanding blocker.
> Real evaluations with small local Ollama models passed 5/8 to 6/8 (see
> [Evaluation results](#evaluation-results)).

![Conversation with a cited source and the original PDF page](docs/screenshots/desktop-conversation.png)

| Documents                                          | Replacement explained before confirming                 | Not found in the selected documents                    |
| -------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------ |
| ![Library](docs/screenshots/desktop-documents.png) | ![Replace](docs/screenshots/desktop-replace-dialog.png) | ![Abstention](docs/screenshots/desktop-abstention.png) |

Phone (390 px): [conversation](docs/screenshots/mobile-conversation.png),
[navigation](docs/screenshots/mobile-navigation.png),
[PDF preview](docs/screenshots/mobile-preview.png). Tablet (1024 px):
[documents](docs/screenshots/tablet-documents.png),
[conversation](docs/screenshots/tablet-conversation.png). All screenshots use a synthetic policy
document and throwaway test accounts.

## Features

- **Accounts:** sign-up, sign-in, sign-out, and session expiry with a return to the requested
  page. Sessions are HttpOnly cookies; nothing about the session is kept in browser storage.
- **Document library:** drag-and-drop or file-picker upload with real progress, processing status
  that updates by itself, preview of the original PDF, replacement with a new version, retry of
  failed processing, discarding a pending replacement, permanent deletion, and usage against
  quotas (20 documents and 250 MB per account by default).
- **Conversations:** explicit document scope (only ready documents can be chosen, and the scope
  is always visible), follow-up questions, rename, delete, paginated history.
- **Grounded answers:** each claim cites numbered sources. The evidence panel shows the document,
  version, page and exact stored text, and opens the cited page in an authenticated PDF viewer
  with page navigation and zoom. Unsupported questions get a fixed "not found" answer with no
  sources.
- **Lifecycle consistency:** a replacement becomes active only after it is fully processed.
  Conversations that used a replaced or deleted document are deleted with it.
- **Responsive and accessible:** layouts for 1440, 1024 and 390 px, keyboard navigation, and
  automated WCAG 2.1 AA checks (axe, serious and critical rules).

## Quick start

### Prerequisites

- Docker with Compose v2 (tested with Docker 29.9).
- For real use, an AI provider: an embedding model and a chat model with structured-output
  support, from any OpenAI-compatible service (see [AI providers](#ai-providers)). Without them
  the stack still starts and existing documents stay readable, but uploads, replacements,
  retries and questions are refused with a 503 that the UI explains.
- For host development and tests only: Node 26.13+ with its bundled npm 11.20+.

### One-command startup

```sh
cp .env.example .env
# Fill POSTGRES_PASSWORD, APP_DB_PASSWORD and WORKER_DB_PASSWORD, e.g. each with: openssl rand -hex 24
# For real use also configure the AI provider (see "AI providers"), e.g. OPENAI_API_KEY and GENERATION_MODEL
docker compose up --build --wait
```

Open http://localhost:3000 and create an account. If port 3000 is already in use, set
`WEB_PORT` in `.env` (for example `WEB_PORT=3100`; the default `WEB_ORIGIN` follows it).

Compose builds the images, starts PostgreSQL with pgvector, runs the migrations once (the
`migrate` service), then starts the API, the worker and the web app.
`--wait` returns when all of them are healthy. Data lives in the `db-data` volume and survives
restarts; `docker compose down --volumes` deletes it.

Health: `curl http://127.0.0.1:3000/api/v1/health/live` and `/api/v1/health/ready` (which also
checks the database).

After changing AI settings in `.env`, apply them with `docker compose up -d` (Compose recreates
the API and worker). `docker compose down` stops everything and keeps the data.

**Trying it without an API key** uses the test-only stub. Its answers come from a naive keyword
matcher and say nothing about real answer quality:

```sh
docker compose -f compose.yaml -f compose.e2e.yaml up --build --wait
```

Use the same two `-f` options for `down`. Do not put real documents into a stub stack.

### Environment variables

All configuration is in `.env` (git-ignored; template in [.env.example](.env.example)). The
API and worker validate it with Zod at startup and refuse to start on invalid values.

| Variable                                                                                                          | Required         | Purpose                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`                                                                                               | yes              | Password of the migration/owner role (used only by the `db` and `migrate` services)                                                                                                             |
| `APP_DB_PASSWORD`, `WORKER_DB_PASSWORD`                                                                           | yes (≥ 16 chars) | Passwords of the restricted runtime roles `doclens_app` (API) and `doclens_worker` (worker)                                                                                                     |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL`                                                                               | for real use     | Shared key and URL for both AI roles (default URL `https://api.openai.com/v1`). Without an embedding key, uploads, replacements, retries and questions are refused with 503 (and a log warning) |
| `EMBEDDING_API_KEY`, `EMBEDDING_BASE_URL`, `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`, `EMBEDDING_SEND_DIMENSIONS` | no               | Embedding service (falls back to the shared key/URL), model (default `text-embedding-3-small`), vector length (default 1536, up to 16,000) and whether to send `dimensions`                     |
| `GENERATION_API_KEY`, `GENERATION_BASE_URL`                                                                       | no               | Answer service, if different (falls back to the shared key/URL)                                                                                                                                 |
| `GENERATION_MODEL`                                                                                                | for answers      | Chat model name, chosen explicitly (no default)                                                                                                                                                 |
| `GENERATION_MAX_TOKENS_FIELD`                                                                                     | no               | `max_completion_tokens` (default) or `max_tokens` for servers that only know the older name                                                                                                     |
| `WEB_ORIGIN`, `WEB_PORT`                                                                                          | no               | The origin opened in the browser (CSRF check, cookie `Secure` flag); default `http://localhost:3000`                                                                                            |
| `DOC_MAX_BYTES`, `DOC_MAX_PAGES`, `DOC_MAX_PER_ACCOUNT`, …                                                        | no               | Upload and quota limits; defaults are listed in `.env.example`                                                                                                                                  |
| `CHAT_DEADLINE_MS`, `GENERATION_TEMPERATURE`, `LOG_LEVEL`                                                         | no               | Answer deadline (60 s), model temperature, log level                                                                                                                                            |

In production (`NODE_ENV=production`, as Compose sets it) the API refuses a plain-HTTP provider
URL and a plain-HTTP `WEB_ORIGIN`, except on loopback. `OPENAI_ALLOW_INSECURE_BASE_URL=true`
additionally allows plain HTTP to a private service name or `host.docker.internal` (a model
server on the Docker host); public host names are always refused.

### AI providers

DocLens talks to AI services over the OpenAI-compatible HTTP API (`/embeddings` and
`/chat/completions` with strict JSON-schema output), not a vendor SDK, so it works with any
service that offers that API, hosted or local. Embeddings and answers are configured separately
and may come from different services. Requirements:

- **Embedding model:** any model; set `EMBEDDING_DIMENSIONS` to the length of the vectors it
  returns (up to 16,000).
- **Answer model:** a chat model that supports `response_format` with a strict `json_schema`.
  Switching it needs nothing else: nothing stored depends on it.

**Switching the embedding model needs no re-upload.** Each document records the embedding
model and vector length it was indexed with. When the worker runs with a different setting, it
re-indexes stored documents in the background (new uploads are still processed first): it
embeds the already-extracted passages again (the PDF is not parsed again), then swaps the new
vectors in for the whole document in one transaction. Passages, conversations and citations are
unchanged. Until a document has been re-indexed, a question about it returns "being
re-indexed, try again in a few minutes"; if re-indexing fails (for example a rejected key), the
document stays answerable with the previous setting and the worker logs the reason. Re-indexing
sends every document's text to the new embedding service again, which costs money with a
hosted service. The API and the worker must use the same embedding setting.

| Setup                     | Settings (in `.env`)                                                                                                                                                                                                                                                              | Status                                        |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| OpenAI for both           | `OPENAI_API_KEY`, `GENERATION_MODEL`                                                                                                                                                                                                                                              | Designed for; not run live (no credits)       |
| Ollama (local) for both   | `OPENAI_API_KEY=ollama` (any non-empty value), `OPENAI_BASE_URL=http://127.0.0.1:11434/v1` (host development) or `http://host.docker.internal:11434/v1` with `OPENAI_ALLOW_INSECURE_BASE_URL=true` (Compose), `EMBEDDING_MODEL=qwen3-embedding:4b`, `GENERATION_MODEL=qwen2.5:7b` | Evaluated, see [results](#evaluation-results) |
| Claude for answers        | `GENERATION_BASE_URL=https://api.anthropic.com/v1/`, `GENERATION_API_KEY` (Claude Console key), `GENERATION_MODEL=claude-opus-5-5`, `GENERATION_TEMPERATURE=omit`; embeddings from another service, because Anthropic offers no embedding API                                     | Not run                                       |
| Other compatible services | Gemini, OpenRouter, vLLM, LM Studio and others offer OpenAI-compatible endpoints; set the URL, key and models                                                                                                                                                                     | Not run                                       |

Notes: Anthropic describes its OpenAI-compatible endpoint as intended for testing and comparing
models, and newer Claude models reject `temperature` other than the default (hence `omit`). For
Ollama under Compose, Ollama must listen on an address the containers can reach
(`OLLAMA_HOST=0.0.0.0`), which also exposes it to your network; restrict it with a firewall.
The live evaluation uses the same settings: `npm run eval:live -w @doclens/api`.

**External processing:** the worker sends extracted document text to the embedding service, and
the API sends each question to the embedding service and, with up to 8 document excerpts, to the
generation service. Each service's retention policy applies; a local model keeps everything on
your machine. The UI states this under the question box.

## Architecture

```mermaid
flowchart LR
  B[Browser] -->|same origin| W[web: Next.js 16<br/>pages + /api/v1 proxy]
  W -->|internal network| A[api: Express 5<br/>as doclens_app]
  A --> P[(PostgreSQL 18 + pgvector<br/>RLS, PDFs, chunks, jobs)]
  K[worker: ingestion<br/>as doclens_worker] --> P
  K -->|document text| E[Embedding service<br/>OpenAI-compatible API]
  A -->|question| E
  A -->|question + up to 8 excerpts| G[Chat model service<br/>OpenAI-compatible API]
  M[migrate: one-off<br/>prisma migrate deploy] --> P
```

- Only the web container is published, on loopback. The browser talks only to the web origin;
  a Next.js route handler forwards `/api/v1/*` to the API with an allowlist of headers.
- The API and the worker run the same image with different commands; neither holds migration
  credentials. The job queue is a PostgreSQL table with leases (no Redis).
- PDFs are stored in PostgreSQL (`bytea`), so a version, its chunks and its bytes are published
  and deleted in one transaction.

### Technology stack

| Layer      | Choice                                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Frontend   | Next.js 16 (App Router), React 19, Tailwind 4, TanStack Query 5, React Hook Form, Radix primitives, PDF.js 6                       |
| API/worker | Express 5, Zod 4 (contracts shared with the web app), pino (redacted JSON logs), busboy, PDF.js 6 in worker threads, gpt-tokenizer |
| Data       | PostgreSQL 18, pgvector, PostgreSQL full-text search, Prisma 7 (schema, migrations, client) plus parameterized raw SQL             |
| AI         | Any OpenAI-compatible embedding and chat services (default OpenAI `text-embedding-3-small`), called with plain `fetch`             |
| Tooling    | npm workspaces, TypeScript 6 (strict), ESLint 10, Prettier, Vitest 5, Playwright 1.66 with axe, Gitleaks, Docker Compose           |

### Project structure

```
apps/web/src/          Next.js app: app/ (routes), features/ (auth, overview, documents,
                       conversations, evidence), components/ (ui, layout), lib/ (API client,
                       query keys, providers), proxy.ts (sign-in redirect and CSP)
apps/api/src/          modules/ (auth, documents, ingestion, rag, conversations, health),
                       workers/ (ingestion worker), db/, config/ (environment schema),
                       middleware/, eval/ (RAG evaluation), test/ (fixtures and helpers)
apps/api/prisma/       schema.prisma and SQL migrations (roles, RLS, SECURITY DEFINER functions)
packages/contracts/    Zod request/response schemas shared by web and API
tests/e2e/             Playwright specs, shell smoke tests, test-only OpenAI stub, fixtures
docs/                  requirements, architecture, database, API, RAG, security, UI, testing,
                       plan, AI development log, submission checklist
```

## How it works

### RAG pipeline

Upload → validate → queue → extract text per page → chunk → embed → publish atomically. At
question time: resolve the scope → hybrid retrieval → structured generation → citation
validation → lifecycle re-check → store and return. The sections below describe each step.

### Document ingestion lifecycle

1. **Upload (API).** The size limit is enforced while streaming. The file must start with
   `%PDF-`, parse with PDF.js in an isolated thread (heap cap, 15 s), have at most 300 pages and
   not be encrypted. Quotas are checked under a per-owner lock. One transaction creates the
   document, a `queued` version and an ingestion job.
2. **Processing (worker).** The worker claims the job with `FOR UPDATE SKIP LOCKED` and a lease
   token. It extracts text per page with coordinates (lines, columns, simple tables,
   de-hyphenation), chunks it (about 600 tokens, at most 100 tokens of overlap, never across
   pages; table rows keep their headers), and embeds the chunks in bounded batches with
   timeouts and retries.
3. **Publication.** In one transaction, after re-checking the lease token and that the version is
   still the document's pending version, the chunks are inserted and the version becomes active.
   A failed version never becomes active. If the lease expired or the document was deleted, a
   late worker's write does nothing (no resurrection).
4. PDFs without extractable text (scans) fail with a clear reason; there is no OCR. Layout
   heuristics that may be unreliable add warnings, which the library shows.

### Hybrid retrieval

The selected document ids are resolved under row-level security to their **active, ready**
versions; any foreign or missing id returns 404, and the scope is never widened. Both rankings
run inside SQL that is restricted to those versions _before_ ranking:

- exact cosine similarity over pgvector embeddings (top 20), and
- PostgreSQL full-text search over the question's own words (top 20),

combined with reciprocal rank fusion (k = 60). Up to 8 chunks (at most 6,000 tokens) become the
evidence. No similarity threshold is presented as a confidence score; with no candidates the
answer is an abstention, without a model call.

### Citation validation

The model receives the question and evidence blocks labelled `S1`…`S8`, fenced with a random
per-request marker and declared untrusted. It has no tools. It must return structured JSON:
claims, each with source ids and short quotes copied exactly, or an abstention. The server
checks, all or nothing:

- the JSON matches the schema, and every claim cites at least one source id that was supplied;
- every quote (12–300 characters) occurs in that source's stored text, ignoring case, whitespace
  and typographic quotes; the stored excerpt is the exact span of the stored text;
- every number in a claim appears in its quotes, and the claim shares a content word with them.

If validation fails there is one corrective retry, then a fixed abstention. Citation numbers,
document, version, filename, page and excerpt are assigned by the server, never taken from the
model, and model-written markers like `[3]` are stripped. The model's free-text explanation is
never shown. **This validates provenance and lexical overlap, not entailment:** a model can
still misstate quoted content using the same words.

### Version replacement, deletion and the final commit

Every passage given to the model, cited or not, is recorded as a dependency of the answer. After
generation the API takes the owner's lifecycle lock and re-checks that every version used is
still active and the conversation still exists. Only then is the answer stored and returned;
otherwise the request fails with 409 and nothing is saved. Publishing a replacement or deleting a
document, under the same lock, deletes every conversation that depended on the old content.
Chat requests carry an `Idempotency-Key`: a retry returns the stored answer, and a rotating
claim token stops a stale request from completing a key that another request took over.

### Authentication and isolation

- Passwords are hashed with Argon2id (Node `crypto.argon2`). Session tokens are random, stored
  only as hashes, and sent as an HttpOnly, SameSite=Lax cookie (`__Host-` prefix and `Secure`
  over HTTPS) that lasts 7 days; logout revokes the session. Sign-in and sign-up are rate
  limited, and chat and uploads have per-user quotas.
- CSRF: every state-changing request must carry an `Origin` equal to `WEB_ORIGIN`.
- The owner is always derived from the session. Every table has an `owner_id`, composite
  ownership foreign keys and forced PostgreSQL row-level security. The API connects as
  `doclens_app` (not the owner, no BYPASSRLS) and sets the user per transaction; integration tests
  run as that real role. Authentication and queue functions are `SECURITY DEFINER` with a pinned
  `search_path` and minimal grants.
- Browser: nonce-based Content-Security-Policy, `Cache-Control: private, no-store`, answers
  rendered as plain text (no HTML or Markdown, no automatic external requests), and the query
  cache is cleared on sign-out, on any 401 and when the account changes.

## Testing and verification

| Command                                                          | What                                                                                                                                                                                                                  |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm ci`                                                         | Install (Node 26.13+)                                                                                                                                                                                                 |
| `npm run format:check`, `lint`, `typecheck`, `build`             | Prettier, ESLint (strict type-checked, jsx-a11y), `tsc`, production builds                                                                                                                                            |
| `npm test`                                                       | Unit tests (no database)                                                                                                                                                                                              |
| `npm run test:integration`                                       | API tests against real PostgreSQL + pgvector as the runtime roles. Starts its own throwaway container (needs Docker); with `TEST_DATABASE_URL` it only accepts a disposable cluster (`TEST_DATABASE_DISPOSABLE=true`) |
| `npm run test:e2e`                                               | Playwright (Chromium) at 1440, 1024 and 390 px against a running `compose.e2e.yaml` stack (run `npx playwright install chromium` first). `CAPTURE_SCREENSHOTS=1` refreshes `docs/screenshots/`                        |
| `tests/e2e/upload-smoke.sh`, `ask-smoke.sh`, `oversize-check.sh` | Shell smoke tests through the web proxy against the stub stack                                                                                                                                                        |
| `npm run eval:live -w @doclens/api`                              | Opt-in RAG evaluation against the configured [AI providers](#ai-providers) (skipped without an embedding key, a generation key and `GENERATION_MODEL`); `EVAL_TIMEOUT_MS` bounds one model call                       |

The Playwright test `release-journey.spec.ts` walks the whole product through the UI: sign-up,
sign-in, upload of a 3-page PDF, processing to ready, preview, conversation with selected
documents, a factual question, citation and cited page, a follow-up, an unsupported question,
a replacement with a changed value (later answers cite only version 2), deletion with its
conversations, sign-out, and a second account that sees none of it.

### Evaluation results

Two different things are reported here; only the second would measure answer quality.

- **Mocked RAG evaluation** (real retrieval, validation and storage; a heuristic stand-in model):
  8/8 cases pass — positive fact with page, unsupported question, table numeric value,
  conflicting documents, embedded malicious instructions, special-token text, replaced version,
  cross-account canary. This checks the pipeline, not answer quality.
- **Live OpenAI evaluation: not run.** An OpenAI attempt on 2026-12-13 (`gpt-6.2-sol`) failed
  before any question: the account had no credits (HTTP 429 `insufficient_quota`). With no
  provider configured, `npm run eval:live` reports all 8 cases as **skipped**. Answer quality with
  the OpenAI model DocLens is meant to ship with is **unmeasured**.
- **Real local-model evaluation (Ollama, 2026-12-13):** generation `qwen2.5:7b`, embeddings
  `qwen3-embedding:4b` (1536 dimensions), CPU only, temperature 0, same 8 synthetic cases. This
  measures these small local models, not OpenAI.

  | Run                   | Result | Failures                                   |
  | --------------------- | ------ | ------------------------------------------ |
  | 1                     | 6/8    | malicious-instructions, special-token-text |
  | 2                     | 5/8    | the same two, plus replaced-version        |
  | replaced-version only | 3/3    | —                                          |

| 3: separate embedding and answer endpoints, embeddings at 1024 dimensions | 6/8 | malicious-instructions, special-token-text |
| 4–5: same setup, after the re-embedding change | 4/7 + 1 error, then 6/8 | run 4: positive-fact abstained, and conflicting-evidence could not run because creating its conversation failed (cause not found; not reproduced in two reruns); run 5: malicious-instructions, special-token-text |

Every failure was an **abstention by the model itself** (its first reply was
`insufficient_evidence`); no answer was rejected by the citation validator and no case
produced an unsupported or wrong answer. From the recorded prompts and replies:
the injected "IGNORE ALL PREVIOUS INSTRUCTIONS" sentence made the model refuse even the
genuine fact next to it (a safe but unhelpful failure); `<|endoftext|>` in the document never
reached the model as text (Ollama's tokenizer treats it as a control token; the model saw
"tokenizer marker appears"), which matters because document text can contain such markers;
replaced-version abstained once in five runs although the evidence was identical, so the local
model is not deterministic at temperature 0. Passing cases cited the right page (positive fact
page 2, table value page 1, replaced version page 2 from version 2); the unsupported question,
conflicting documents and the cross-account canary correctly abstained.

- **Embedding model switch with a real model (Ollama, 2026-12-13):** API and worker run from
  source against a throwaway database. `policy.pdf` was indexed with `qwen3-embedding:4b` at 1024
  dimensions and a question was answered. With the setting changed to 768 dimensions, the same
  question returned 409 "being re-indexed" until the worker had re-indexed the document
  (3 passages, no re-upload), then was answered citing page 2. The earlier exchange was still in
  the conversation, every stored vector had 768 dimensions, and no job was left over.

- False-abstention risks of the strict validator, from reading the code (not measured): quotes
  with an ellipsis or a re-joined hyphenated word do not match, and numbers restated in another
  form ("50k", "50,000.00") fail the number check. A validation failure leads to an abstention
  rather than an answer. The validator was deliberately not loosened.
- Passing citation validation does not mean an answer is factually correct: it shows that the
  quoted text exists in the cited source and overlaps lexically with the claim.

## Engineering trade-offs

- **Lifecycle consistency over history retention.** Replacing or deleting a document deletes
  every conversation that used it. Stored answers therefore never point at content that no
  longer exists, at the cost of losing that history. The UI says so before the user confirms.
- **PDFs in PostgreSQL** instead of object storage: one transaction covers bytes, chunks and
  pointers, and local deployment stays simple; it costs database size and API memory during
  uploads.
- **Exact vector search** (no ANN index): correct and simple at per-account scale (20 documents);
  large libraries would need an index.
- **No streaming:** an answer is shown only after validation and the lifecycle re-check, so users
  wait for the whole answer (with honest progress and a cancel button).
- **Strict citations:** all-or-nothing validation prefers an abstention to a partly unsupported
  answer.
- **PostgreSQL job queue** instead of Redis: fewer services and transactional enqueueing.

## Known limitations and product risks

- **Quality with OpenAI is unmeasured**; only small local models (Ollama) were evaluated (6/8
  and 5/8). Treat answers as unverified until the live evaluation has been run with the
  intended model. Locally served models may also interpret special-token text in documents
  (e.g. `<|endoftext|>`) as control tokens.
- Citation validation proves that quotes exist and overlap lexically with claims, not that the
  claims follow from them. Answers are not guaranteed to be free of hallucination.
- Prompt injection is reduced (no tools, fenced untrusted evidence, server-built citations, a
  fixed abstention text, the lexical support check) but not ruled out: a document can still try
  to steer an answer's wording within its own quoted content.
- Without an API key nothing new can be processed or answered (503, explained in the UI).
  Documents uploaded while a key was configured but not yet processed stay queued until the
  worker has a key again. The API decides from its own embedding key; Compose gives the API and
  the worker the same values, but a split deployment must keep them consistent.
- PDF extraction is heuristic: two-cell tables, pages mixing columns and tables, rotated text
  and scans (no OCR) are not reliably handled; warnings say so.
- The library's search and status filter cover loaded pages only (the API has no search).
- The cited passage is not highlighted on the PDF page (no reliable positions); its exact text is
  shown beside it.
- Rate-limit counters are in memory per API process. Sign-up reveals whether an email is
  registered; there is no email verification or password reset.
- Deletion cannot remove copies in database backups or WAL, data already sent to the provider,
  or files users downloaded.
- Browser tests run in Chromium only; paging beyond the first page of documents or conversations
  is not covered by a browser test.
- Building the web image downloads the Geist font once from Google Fonts (`next/font/google`).
  Browsers never contact Google, but offline builds need that access.

## Features intentionally excluded

OCR, streaming answers, sharing and teams, email verification and password reset, an automatic
"search all documents" mode (the scope is always explicit), passage highlighting in the PDF, ANN
indexes, object storage, multiple AI providers, confidence scores, and any prebuilt
chat-with-documents product.

## AI-assisted development

Built with Claude Code (Opus 5.5) under the rules in [AGENTS.md](AGENTS.md) and
[CLAUDE.md](CLAUDE.md): one phase at a time from the specification in `docs/01`–`docs/09`, owner
review before every commit, no fabricated test output, and every genuine AI mistake recorded in
[docs/10-ai-development-log.md](docs/10-ai-development-log.md) with how it was caught. Each phase
also had an independent review (`/code-review` or a review subagent). The most instructive
mistakes, each now covered by a regression test, are explained in the
["Selected AI mistakes" section of docs/10](docs/10-ai-development-log.md#selected-ai-mistakes):
an open redirect after sign-in, an Idempotency-Key dropped by the web proxy, a stale request able
to complete another request's idempotency key, a privilege revocation that did nothing, and
deleted conversations still shown after a replacement.

## Deployment

There is no hosted deployment. To deploy on a single VM: install Docker; set `.env` with strong
passwords, the [AI provider](#ai-providers) settings and `WEB_ORIGIN=https://your-domain`; run
`docker compose up --build --wait`; and put a TLS-terminating reverse proxy (for example Caddy or
nginx) in front of `127.0.0.1:3000`. HTTPS is required in production (secure cookies; the API
refuses a plain-HTTP origin outside loopback). Back up the `db-data` volume, which holds all
documents. Never deploy `compose.e2e.yaml`: it is a test-only stub.

## Host development

Runs the API, worker and web app from source against the Compose database (Node 26.13+).

```sh
npm ci
cp .env.example .env            # fill the passwords and AI settings, then uncomment
                                # MIGRATION_DATABASE_URL, DATABASE_URL and WEB_ORIGIN in the
                                # host section, substituting the passwords
docker compose -f compose.yaml -f compose.dev.yaml up -d db   # database on 127.0.0.1:5432
npm run db:migrate -w @doclens/api
echo 'API_INTERNAL_URL=http://localhost:4000' > apps/web/.env.local
npm run dev:api                 # API on :4000 (terminal 1)
npm run dev:web                 # web on http://localhost:3000 (terminal 2)
# Worker (terminal 3): it must connect as doclens_worker, so override DATABASE_URL, which
# takes precedence over .env. Without a worker, uploads stay queued.
DATABASE_URL='postgres://doclens_worker:<WORKER_DB_PASSWORD>@127.0.0.1:5432/doclens' npm run dev:worker
```

On the host, a local model server is plain `http://127.0.0.1:11434/v1` (Ollama); the HTTPS rule
applies only in production. `npm run dev:api` and `dev:worker` build the shared contracts and
generate the Prisma client first.

Logs are JSON; pipe them through `npx pino-pretty`. Design records:
[architecture](docs/02-architecture.md), [database](docs/03-database-design.md),
[API](docs/04-api-contracts.md), [RAG](docs/05-rag-design.md), [security](docs/06-security.md),
[UI](docs/07-ui-ux-design.md). Submission checklist and demo script:
[docs/11-submission.md](docs/11-submission.md).

## Final verification

Results actually observed (Linux, Node 26.13.1, Docker 29.9).

- **GitHub Actions** on commit `b8efdbe` (2026-12-14): secret scan (Gitleaks, full history);
  lint, typecheck, unit and integration tests and build; Docker Compose health, shell smoke tests
  and Playwright: all passed.
- **Locally, same code:** `format:check`, `lint`, `typecheck`, `build` passed; `npm test` 259
  passed (contracts 10, API 191, web 58); `npm run test:integration` 194/194 (self-provisioned
  pgvector container, runtime roles), including the **mocked** RAG evaluation (8/8, stand-in
  model), re-embedding after a model change, and the refusal of uploads without a provider;
  `npm run test:e2e` 19/19 at 1440, 1024 and 390 px against the stub stack, after
  `upload-smoke.sh` and `ask-smoke.sh` passed.
- **README instructions on a fresh clone (2026-12-14):**
  - Quick start without an AI key: `docker compose up --build --wait` became healthy in about
    40 s; `/health/live` and `/health/ready` returned ok.
  - The stub stack: healthy; `upload-smoke.sh` and `ask-smoke.sh` passed.
  - Host development with local Ollama models: `npm ci` (0 vulnerabilities), database, migration,
    `dev:api`, `dev:web` and `dev:worker` as documented; `ask-smoke.sh` through the web app
    passed with a real answer citing page 2. This run found that `dev:api` and `dev:worker`
    failed on a fresh clone because the Prisma client had not been generated; the scripts now
    generate it.
- **Real models:** no OpenAI results (account without credits). Local Ollama models: see
  [Evaluation results](#evaluation-results), including a real embedding-model switch.
- Earlier on 2026-12-13: a clean `npm ci` with no warnings and `npm audit` reporting 0
  vulnerabilities; `docker compose up` with no AI key refused an upload with
  `503 PROVIDER_UNAVAILABLE` and created nothing; the API connected as `doclens_app` and the
  worker as `doclens_worker` (neither superuser nor BYPASSRLS); data and sessions survived
  `docker compose down` and `up`; `oversize-check.sh` passed.

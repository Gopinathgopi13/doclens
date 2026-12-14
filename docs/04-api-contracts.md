# API contracts

Base /api/v1, JSON except multipart upload and PDF bytes. Consistent error: { error: { code, message, requestId } }. Validate with Zod. Use cursor pagination (or bounded limit/offset for MVP). Derive owner from session, never request body. Return 404 for foreign resources. All mutations require same-origin CSRF defense and session except signup/login (still origin checked).

| Method | Path | Result |
|---|---|---|
| POST | /auth/signup | 201 user + session cookie |
| POST | /auth/login | 200 user + session cookie |
| POST | /auth/logout | 204 |
| GET | /auth/me | 200 public profile |
| GET | /documents | 200 list + statuses |
| POST | /documents | multipart file, 202 document + job status |
| GET | /documents/:id | metadata/status/active and pending version |
| GET | /documents/:id/preview | authenticated active PDF, no-store |
| POST | /documents/:id/versions | multipart replacement, 202 |
| POST | /documents/:id/retry | retry failed pending ingestion, 202 |
| DELETE | /documents/:id/pending | discard failed/staged version, 204 |
| DELETE | /documents/:id | hard delete active application data, 204 |
| GET | /conversations | 200 list |
| POST | /conversations | 201 conversation |
| GET | /conversations/:id | 200 conversation with messages/citations |
| POST | /conversations/:id/messages | question + documentIds, 200 grounded result |
| DELETE | /conversations/:id | 204 |
| GET | /health/live | process liveness |
| GET | /health/ready | dependency readiness |

Example answer:
```json
{"status":"answered","answer":"The policy covers eligible inpatient expenses [1].","citations":[{"number":1,"documentId":"uuid","versionId":"uuid","filename":"policy.pdf","page":4,"excerpt":"The policy covers eligible inpatient expenses."}]}
```
Alternative status insufficient_evidence with clear explanation, no fabricated references. Server derives citation metadata from authorized chunks. Preview link resolves current active version and checks version identity; stale citation returns 409/404 rather than opening wrong page. Limit context, question length, upload size, request duration. Error codes: VALIDATION_ERROR, UNAUTHENTICATED, NOT_FOUND, VERSION_CONFLICT, FILE_TOO_LARGE, UNSUPPORTED_PDF, RATE_LIMITED, PROVIDER_UNAVAILABLE. API errors never include stack traces or secrets. Document contracts using generated or maintained OpenAPI if time allows.

## Phase 2 amendments
- Added error codes `INTERNAL_ERROR` (unexpected server failure, 500, no details) and `SERVICE_UNAVAILABLE` (web proxy cannot reach the API: 502; API sends no response headers within `API_PROXY_TIMEOUT_MS`: 504; the timeout never cuts off a body already streaming). Oversized JSON bodies return 413 with `VALIDATION_ERROR`; `FILE_TOO_LARGE` stays reserved for uploads.
- `GET /health/live` → 200 `{ "status": "ok" }`; never checks dependencies.
- `GET /health/ready` → 200 `{ "status": "ok", "checks": { "database": "ok" } }`, or 503 with `"unavailable"` when the database probe fails (2 s bound) or the process is draining for shutdown.
- Every response carries `x-request-id`; a well-formed incoming id (`[A-Za-z0-9_-]{1,128}`) is reused, otherwise one is generated. Schemas live in `packages/contracts`.

## Phase 3 amendments (auth)
- `POST /auth/signup` `{email, password}` → 201 `{ user: { id, email, createdAt } }` + session cookie. Email is trimmed and lower-cased; password 12–128 characters. Duplicate → 409 `EMAIL_ALREADY_REGISTERED` (this reveals that an email is registered; accepted because there is no email verification flow, mitigated by rate limits).
- `POST /auth/login` → 200 same body + a new session cookie; any presented session is revoked first. Wrong password and unknown email both return 401 `INVALID_CREDENTIALS` with identical message and comparable timing.
- `POST /auth/logout` → 204, idempotent: revokes the presented session (if any) and clears the cookie.
- `GET /auth/me` → 200 `{ user }` or 401 `UNAUTHENTICATED`.
- New error codes: `INVALID_CREDENTIALS`, `EMAIL_ALREADY_REGISTERED`, `FORBIDDEN` (403, failed Origin check). `VALIDATION_ERROR` responses may include `details: [{ path, message }]`; submitted values are never echoed. Unknown body fields are rejected.
- Every API response is `Cache-Control: no-store`. Request bodies are validated with the shared Zod schemas in `packages/contracts/src/auth.ts`.

## Phase 4 amendments (documents)
All under `/api/v1/documents`, session required (checked before any body is read), unsafe methods require the `Origin` check. Foreign, missing and malformed ids are 404. Schemas: `packages/contracts/src/documents.ts`.
- `GET /` `?limit=1..50 (default 20)&cursor=<opaque>` → `{ documents, nextCursor, usage: { documentCount, documentLimit, storedBytes, storedBytesLimit } }`, newest first (keyset on created_at, id). Metadata only.
- `POST /` multipart/form-data with exactly one part `file` (and optional `title`) → 202 `{ document }`. Errors: 413 `FILE_TOO_LARGE`, 415 `UNSUPPORTED_MEDIA_TYPE`, 422 `INVALID_PDF` / `ENCRYPTED_PDF` / `TOO_MANY_PAGES`, 409 `QUOTA_EXCEEDED`, 400 `VALIDATION_ERROR`.
- `GET /:id` → `{ document }`. `document.status` ∈ processing, failed, ready, replacing, replace_failed; `activeVersion` / `pendingVersion` carry version number, filename, size, page count, status, `errorCode` (INVALID_PDF, ENCRYPTED_PDF, TOO_MANY_PAGES, UNSUPPORTED_PDF, PROCESSING_TIMEOUT, PROVIDER_UNAVAILABLE, PROCESSING_FAILED) and extraction `warnings` (NO_TEXT_PAGE, LOW_TEXT_PAGE, MULTI_COLUMN_LAYOUT, TABLE_RECONSTRUCTED, UNREADABLE_PAGE).
- `GET /:id/preview[?versionId=]` → the active version's original bytes, `application/pdf`, `Content-Disposition: inline`, `X-Document-Version`, no-store. 409 `VERSION_CONFLICT` if there is no ready version or `versionId` is no longer active.
- `POST /:id/versions` (multipart, same rules) → 202; 409 `VERSION_CONFLICT` while another version is pending.
- `POST /:id/retry` → 202 for a failed pending version (attempts reset); otherwise 409.
- Release amendment: when no embedding provider is configured (no embedding key: neither `EMBEDDING_API_KEY` nor the shared `OPENAI_API_KEY`), `POST /`, `POST /:id/versions` and `POST /:id/retry` return 503 `PROVIDER_UNAVAILABLE` before reading the body ("Document processing is not configured on this server …"), instead of accepting work the worker can never process. Reads, preview and deletion are unaffected. `POST /conversations/:id/messages` also maps a database statement timeout at the final commit (owner lock held too long) to a retryable 503 `SERVICE_UNAVAILABLE`; the transaction rolls back and the Idempotency-Key is released.
- `DELETE /:id/pending` → 204; removes the whole document if it never became ready; 409 if nothing is pending.
- `DELETE /:id` → 204, hard delete including dependent conversations.
- Limits (env, defaults): `DOC_MAX_BYTES` 25 MiB, `DOC_MAX_PAGES` 300, `DOC_MAX_PER_ACCOUNT` 20, `DOC_MAX_ACCOUNT_BYTES` 250 MiB including pending and failed versions; one pending version per document. Quotas are enforced under the owner lifecycle lock.
- New error codes: `UNSUPPORTED_MEDIA_TYPE`, `INVALID_PDF`, `ENCRYPTED_PDF`, `TOO_MANY_PAGES`, `QUOTA_EXCEEDED`.
- Upload admission (review fix): per-user limit of `DOC_UPLOADS_PER_USER` uploads per 15 minutes (429 `RATE_LIMITED`); at most `DOC_UPLOAD_CONCURRENCY` uploads buffered/validated per API process (503 `SERVICE_UNAVAILABLE`, `Retry-After: 5`); quota and pending-version checks run before the PDF inspection (and again under the lock); at most `PDF_INSPECT_CONCURRENCY` inspections at once. An inspection that fails for infrastructure reasons (thread start failure/crash/timeout) returns 503; a file that exhausts the parsing thread's heap cap is rejected with 422 `INVALID_PDF`.
- List cursors carry `created_at` at microsecond precision, so documents created within the same millisecond are never skipped.
- Preview `filename*` is RFC 5987 encoded (including `'`, `(`, `)`, `*`).
- Upload deadlines (Phase 4 finalization): an upload that sends no bytes for `DOC_UPLOAD_IDLE_TIMEOUT_MS` (30 s) or has not finished within `DOC_UPLOAD_DEADLINE_MS` (5 min) gets 408 `REQUEST_TIMEOUT` and its connection is closed; its upload slot is released, as on success, rejection, or client disconnect. Node's own request timeout is set above the deadline.

## Phase 5 amendments (conversations)
Schemas: `packages/contracts/src/conversations.ts`. Session required; unsafe methods need the Origin check; foreign/missing/malformed ids are 404.
- `GET /conversations?limit&cursor` (most recently active first), `POST /conversations {title?}` → 201, `GET /conversations/:id` (conversation + latest 50 messages, newest first, `nextCursor`), `GET /conversations/:id/messages?limit&cursor`, `DELETE /conversations/:id` → 204. Cursors keep microsecond timestamps.
- `POST /conversations/:id/messages {question (≤2000 chars), documentIds (1–20, unique)}`, optional `Idempotency-Key: <uuid>` → 200 `{ status: answered|insufficient_evidence, answer, citations[{number, documentId, versionId, filename, page, excerpt}], userMessage, assistantMessage }`. Errors: 400 invalid input/key, 404 conversation or a document not visible, 409 `VERSION_CONFLICT` (document not ready, wrong embedding model, or changed during answering), 409 `REQUEST_IN_PROGRESS` (same key in flight), 422 key reused with a different body, 429 `RATE_LIMITED` (`CHAT_REQUESTS_PER_USER`/15 min; only requests that reached provider work are counted — invalid input, 404s, not-ready documents, in-progress duplicates, idempotent replays and server-busy responses are not; completed idempotent requests are replayed even after the quota is exhausted), 503 `SERVICE_UNAVAILABLE` (per-process `CHAT_CONCURRENCY` reached) or `PROVIDER_UNAVAILABLE` (not configured, credentials rejected, provider down), 504 (deadline).
- An abstention is stored and returned as a normal assistant message with `status: insufficient_evidence` and no citations. A repeated `Idempotency-Key` returns the stored exchange without calling the model.
- The web proxy forwards `Idempotency-Key`.

## Phase 6 amendments
- `PATCH /conversations/:id {title (1–200 chars, trimmed)}` → 200 `{ conversation }` (added for the rename action in the UI; owner-scoped, Origin-checked, 404 for foreign ids). No other endpoints were added for the frontend.

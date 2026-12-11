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

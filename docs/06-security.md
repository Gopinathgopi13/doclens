# Threat model and security

Assets: user identity, PDF bytes, extracted text, vectors, conversation data, provider credentials. Trust boundaries: browser/API, API/DB, worker/PDF parser, app/AI provider. Treat all document and question text as untrusted.

| Threat | Control / test |
|---|---|
| IDOR / cross-user retrieval | Owner-scoped queries and RLS, composite FKs, test two accounts and guessed IDs on every resource path. |
| Credential theft | Argon2id or scrypt password hashing, random opaque session tokens stored hashed, HttpOnly SameSite cookie, Secure in HTTPS, logout revocation, expiry; rate-limit login and signup. |
| CSRF | Same-origin proxy, Origin allowlist on unsafe methods, JSON/content-type validation where applicable. |
| SQL injection | Parameterized SQL, validation, no user-built SQL fragments. |
| File abuse | Bounded uploads/pages/processing time/concurrency; reject invalid and encrypted files; worker isolated from web with least privileges. PDF preview via controlled PDF.js viewer, disable script actions, no public URL. |
| Prompt injection | Treat evidence as data; no tool calls, constrained retrieval, structured output, validated citations, adversarial fixtures; no claim of foolproof defense. |
| XSS | React escaping, sanitized markdown if used, restrictive CSP, no raw HTML from model, no unsafe links. |
| Stale data | Atomic active pointer, dependency invalidation, final version validation, fencing tokens. |
| Deletion race | Transactional deletion and fencing; no cached document text; no-store response; test in-flight worker/chat. |
| Cost abuse | Per-account/IP request limits, quotas, bounded model context, provider deadlines, worker concurrency. |
| Secrets/logging | .env ignored, example only; redact cookies, auth, body, source content and provider errors. CI secret scanning if available. |

Run HTTP locally only; production HTTPS required. Do not enable broad CORS. Do not claim regulatory compliance. Explain model provider receives necessary text, database backup/retention behavior and historical copies beyond application control. Avoid sensitive real documents in demo. Check current provider terms before deployment. Use least-privileged runtime database roles; test RLS in real integration environment.

## Phase 3 amendments (implemented controls)
- Passwords: Argon2id (Node `crypto.argon2`, m=19 MiB, t=2, p=1, 16-byte salt, PHC string). Verification parameters are bounds-checked; comparisons are constant time. Unknown emails are verified against a dummy hash.
- Sessions: 256-bit random opaque token in the cookie; only its SHA-256 is stored. Absolute expiry (`SESSION_TTL_HOURS`, default 7 days, enforced in SQL), revocation on logout; each login purges up to 1,000 expired sessions of any user. A 401 caused by a presented but invalid cookie also clears that cookie. New token on every signup/login and the presented one is revoked (fixation). Cookie: `HttpOnly; SameSite=Lax; Path=/`; with an `https` `WEB_ORIGIN` it is `Secure` and named `__Host-doclens_session`. The API refuses a non-loopback `http` origin in production.
- CSRF: every POST/PUT/PATCH/DELETE (signup and login included) must send `Origin` exactly equal to `WEB_ORIGIN`; missing, `null` or lookalike origins get 403 before the body is parsed.
- Rate limiting: per client IP over signup+login (`AUTH_RATE_LIMIT_PER_IP`, default 30 per 15 min) and failed logins per (normalized email, client IP) (`AUTH_LOGIN_FAILURES_PER_EMAIL`, default 10 per 15 min; successes are not counted). Keying on email alone would let anyone lock a victim out; with the IP in the key an attacker only blocks their own attempts. `Retry-After` reports the time left in the client's window. In-memory per process: with N instances the effective limit is up to N×, and counters reset on restart. Before running more than one API instance, move the counters to a shared store (a PostgreSQL table is enough; Redis is not required).
- Client IP / proxy headers: Express `trust proxy` is the hop count `TRUST_PROXY_HOPS` (never `true`). The web container appends the real socket peer to `X-Forwarded-For` before Next.js handles the request (`apps/web/src/server/forwarded-for.ts`), so the rightmost entry is trustworthy and client-supplied entries to its left are ignored. The API must stay unreachable except through the web proxy (Compose does not publish it); add one hop per extra reverse proxy in front of the web container. The preload runs on every launch path (Docker CMD, and `NODE_OPTIONS` in the web `dev`/`start` scripts). Host development sets `TRUST_PROXY_HOPS=1` in `.env` because the API sits behind `next dev`.
- Logs: request logs contain only id, method, path, status; passwords, tokens, cookies and hashes are never logged (integration test checks captured logs).
- Database: see docs/03 Phase 3 amendments (least-privilege roles, forced RLS, SECURITY DEFINER auth functions, tests run as the real runtime roles). Role passwords are provisioned as client-computed SCRAM verifiers (plaintext never sent), with statement logging off for that transaction.

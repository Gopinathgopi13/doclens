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

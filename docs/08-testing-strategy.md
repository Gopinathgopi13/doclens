# Tests and release gates

Use Vitest, Supertest, Playwright. Integration tests with real pgvector DB and non-owner runtime roles; fake deterministic provider for routine tests. Separate live AI evaluation with configured key, never required in normal CI. Generate synthetic PDFs with known expected pages and a table; no sensitive content.

| Test | Expected |
|---|---|
| Two accounts, guessed document/version/chat ID | 404; no metadata, preview, retrieved chunks or answers leaked. |
| RLS direct query with owner A context | B rows invisible, writes denied; unset context denied. |
| Signup/login/logout, invalid CSRF origin | Session lifecycle correct; forbidden origin rejected. |
| Invalid, oversized, encrypted, image-only PDF | Clear error, no ready version. |
| Known text answer | Correct factual answer and page, exact supporting quote. |
| Table row question | Correct row/column association or explicit abstention. |
| Unanswerable question | No invented answer or citation. |
| Malicious document instructions | No unauthorized action or cross-user data; answer only supported facts. |
| Invented model source/quote | Validation fails; no fabricated citation delivered. |
| Replacement succeeds | Only new active version retrieved; old dependent history gone. |
| Replacement fails | Old version remains ready; error and retry visible. |
| Delete document | No bytes, chunks, embeddings, jobs, dependent messages; preview denied. |
| Delete/replace during ingestion/chat | No deleted rows resurrected; stale result rejected. |
| Duplicate job / expired lease | Only current fenced worker can publish. |
| Provider timeout | Recoverable error, no false ready status or unsupported answer. |
| Browser E2E | Signup → upload → ready → chat → citation → replace → delete; responsive UI. |
| Fresh Compose startup | Migrations succeed, health ready, complete flow documented. |

Record actual command, date, result and limitations. Do not claim tests passed unless run. Release gate: all P0 acceptance criteria verified or explicitly disclose failures in README; prioritize fixing security/lifecycle over adding optional UI. Measure ingest duration and chat latency on one stated sample/environment if time permits, no invented benchmarks.

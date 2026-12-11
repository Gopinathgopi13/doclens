# Database and lifecycle

All IDs UUID, timestamps timestamptz, foreign keys and indexes. Migrations create pgvector and explicit runtime roles (not owner/superuser/BYPASSRLS).

| Table | Principal fields |
|---|---|
| users | id, email unique normalized, password_hash, created_at |
| sessions | token_hash unique, user_id, expires_at, created_at |
| documents | id, owner_id, title, active_version_id nullable, pending_version_id nullable, created_at, updated_at |
| document_versions | id, owner_id, document_id, version_no, filename, sha256, mime, original_bytes, status, page_count, warnings, created_at |
| document_chunks | id, owner_id, document_id, version_id, page_number (1-based), ordinal, text, embedding vector(1536), search_tsv, optional layout metadata |
| ingestion_jobs | id, owner_id, document_id, version_id, status, attempts, lease_token, lease_until, run_after, error_code |
| conversations | id, owner_id, title, created_at, updated_at |
| messages | id, owner_id, conversation_id, role, content, created_at |
| message_sources | owner_id, message_id, version_id, chunk_id; record every version in model context, including uncited retrieved sources |
| message_citations | owner_id, message_id, chunk_id, ordinal |

Enforce composite ownership foreign keys across related data; enforce document-version identity for active/pending pointers. Unique (document_id, version_no), (version_id, ordinal). Index owner/document/status, message chronology, queue claims, GIN for tsvector. Start exact cosine ranking over bounded owner scope; avoid approximate-index filtered recall problems; benchmark before adding HNSW. Apply RLS to owned tables with transaction-local owner context (set_config(..., true)); use WITH CHECK, deny by default, FORCE RLS where appropriate. Worker access via narrowly privileged role or explicit owner-scoped transactions; queue claim mechanism must not expose arbitrary tenant rows to API. Document auth/session tables have separate restricted access patterns. Verify RLS with actual runtime role, not migration owner.

## Upload and replace
Transaction creates document/version/job and pending pointer; enforce limits under owner/document lock. Only one pending version per document. Worker claims with SKIP LOCKED, lease token, attempt count. Expired leases reclaimable; final writes verify current token and pending version while locking document. Do external calls outside DB transactions. Final transaction inserts chunks, marks ready, changes active pointer, clears pending pointer, removes obsolete bytes/chunks/jobs, and invalidates affected conversations. Failure keeps old active version, records safe error, supports retry or discard. Duplicate delivery cannot republish. Initial upload has no active version until ready.

## Delete and historical data
Use a short owner-level transaction advisory lock for lifecycle mutations and final chat commit, then document locks as needed; consistent lock order. Delete document and related versions/jobs/chunks/bytes via explicit deletes/cascades. Conservatively delete entire affected conversations (including user follow-ups that might repeat document data) on replace/delete; explain this policy in UI before mutation. Record dependencies for all retrieved context and selected documents where used in a conversation (add conversation_documents owner/document mapping); conservatively invalidate any conversation with unknown scope. Workers must never recreate deleted rows. No log of source text. Client invalidates queries and clears displayed dependent chat on mutation. Historical browser copies, backups and AI provider retention cannot be recalled; explain actual limitations.

## Concurrent chat
Capture active version IDs during retrieval. After generation acquire owner lifecycle lock, verify versions still active and conversation still exists before writing/returning answer; otherwise return 409, no stale persistence. Do not stream unverified text. An answer already delivered cannot be recalled; define ordering at final validation/commit, not network delivery. Test delete/replace during in-flight provider call. Do not feed old assistant messages back as evidence.

-- Phase 4: ingestion. Embedding provenance, the job-claim function and worker privileges.

-- 1. Embedding provenance per version ---------------------------------------------------
ALTER TABLE "document_versions" ADD COLUMN "embedding_model" TEXT;
ALTER TABLE "document_versions" ADD COLUMN "embedding_dimensions" INTEGER;
-- hand-written: a ready version always records which model produced its vectors.
ALTER TABLE "document_versions"
  ADD CONSTRAINT "document_versions_ready_has_embedding_model"
    CHECK ("status" <> 'ready' OR ("embedding_model" IS NOT NULL AND "embedding_dimensions" = 1536));

-- hand-written: claim lookups (queued and due, or running with an expired lease).
CREATE INDEX "ingestion_jobs_claim_queued_idx" ON "ingestion_jobs" ("run_after") WHERE "status" = 'queued';
CREATE INDEX "ingestion_jobs_claim_expired_idx" ON "ingestion_jobs" ("lease_until") WHERE "status" = 'running';

-- 2. Queue role and claim function ------------------------------------------------------
-- doclens_queue (NOLOGIN) owns the SECURITY DEFINER claim function. It can read and lease
-- ingestion_jobs rows of every owner, and nothing else: no documents, bytes or chunks. The
-- worker gets only EXECUTE on the function; all document access afterwards happens under the
-- claimed job's owner context, through the normal RLS policies.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doclens_queue') THEN
    CREATE ROLE doclens_queue NOLOGIN;
  END IF;
  ALTER ROLE doclens_queue NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT NOLOGIN;
END $$;

GRANT USAGE ON SCHEMA public TO doclens_queue;
GRANT SELECT ON ingestion_jobs TO doclens_queue;
GRANT UPDATE (status, attempts, lease_token, lease_until, updated_at) ON ingestion_jobs TO doclens_queue;
CREATE POLICY ingestion_jobs_queue_claim ON ingestion_jobs FOR ALL TO doclens_queue USING (true) WITH CHECK (true);

-- Atomically leases one eligible job: queued and due, or running whose lease expired (worker
-- crash). SKIP LOCKED lets concurrent workers claim different jobs without blocking. Each claim
-- issues a fresh lease token (the fencing token) and counts an attempt. Returns only what the
-- worker needs to locate the job under owner context.
CREATE FUNCTION ingestion_claim_job(p_lease_seconds integer)
  RETURNS TABLE (job_id uuid, owner_id uuid, document_id uuid, version_id uuid, lease_token uuid, attempts integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 10 AND 3600 THEN
    RAISE EXCEPTION 'lease out of range' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH candidate AS (
    SELECT j.id
    FROM public.ingestion_jobs j
    WHERE (j.status = 'queued' AND j.run_after <= now())
       OR (j.status = 'running' AND j.lease_until < now())
    ORDER BY j.run_after, j.created_at
    LIMIT 1
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.ingestion_jobs AS u
  SET status = 'running',
      attempts = u.attempts + 1,
      lease_token = gen_random_uuid(),
      lease_until = now() + make_interval(secs => p_lease_seconds),
      updated_at = now()
  FROM candidate
  WHERE u.id = candidate.id
  RETURNING u.id, u.owner_id, u.document_id, u.version_id, u.lease_token, u.attempts;
END
$$;

ALTER FUNCTION ingestion_claim_job(integer) OWNER TO doclens_queue;
REVOKE ALL ON FUNCTION ingestion_claim_job(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingestion_claim_job(integer) TO doclens_worker;

-- 3. Worker privileges for publication and invalidation ---------------------------------
-- Publishing records provenance, and removes the obsolete version (bytes, chunks and job
-- cascade with it). Invalidating dependent conversations needs to find them: the worker may
-- read only message ids and conversation ids, never message content; deleting a conversation
-- cascades its messages, sources and citations through foreign keys.
GRANT UPDATE (embedding_model, embedding_dimensions) ON document_versions TO doclens_worker;
GRANT DELETE ON document_versions TO doclens_worker;
GRANT SELECT (id, owner_id, conversation_id) ON messages TO doclens_worker;

-- Post-release amendment (docs/02): changing the embedding model no longer requires
-- re-uploading documents. The worker re-embeds the stored chunk text of every ready version
-- whose model or vector length differs from its configuration, and swaps the vectors in
-- atomically. Chunk ids and text are unchanged, so conversations and citations stay valid.

-- 1. Vectors of any width ---------------------------------------------------------------
-- Retrieval only ever compares vectors of versions recorded with the configured model and
-- length (checked in the query itself), so the column no longer needs one fixed width.
-- There is no ANN index (exact search), which is what allows an unconstrained column.
ALTER TABLE "document_chunks" ALTER COLUMN "embedding" TYPE vector;

ALTER TABLE "document_versions" DROP CONSTRAINT "document_versions_ready_has_embedding_model";
ALTER TABLE "document_versions"
  ADD CONSTRAINT "document_versions_ready_has_embedding_model"
    CHECK ("status" <> 'ready' OR ("embedding_model" IS NOT NULL AND "embedding_dimensions" IS NOT NULL
                                AND "embedding_dimensions" BETWEEN 1 AND 16000));

-- 2. Job kinds ----------------------------------------------------------------------------
CREATE TYPE "job_kind" AS ENUM ('ingest', 'reembed');
ALTER TABLE "ingestion_jobs" ADD COLUMN "kind" "job_kind" NOT NULL DEFAULT 'ingest';
ALTER TABLE "ingestion_jobs" ADD COLUMN "target_model" TEXT;
ALTER TABLE "ingestion_jobs" ADD COLUMN "target_dimensions" INTEGER;
ALTER TABLE "ingestion_jobs"
  ADD CONSTRAINT "ingestion_jobs_reembed_has_target"
    CHECK ("kind" = 'ingest' OR ("target_model" IS NOT NULL AND "target_dimensions" IS NOT NULL));

-- 3. Worker: may replace embeddings, never chunk text or identity ------------------------
GRANT UPDATE (embedding) ON document_chunks TO doclens_worker;

-- 4. Claim function now also returns the job kind ----------------------------------------
DROP FUNCTION ingestion_claim_job(integer);
CREATE FUNCTION ingestion_claim_job(p_lease_seconds integer)
  RETURNS TABLE (job_id uuid, owner_id uuid, document_id uuid, version_id uuid, lease_token uuid, attempts integer, kind text)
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
    -- New uploads before background re-embedding.
    ORDER BY (j.kind = 'reembed'), j.run_after, j.created_at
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
  RETURNING u.id, u.owner_id, u.document_id, u.version_id, u.lease_token, u.attempts, u.kind::text;
END
$$;

ALTER FUNCTION ingestion_claim_job(integer) OWNER TO doclens_queue;
REVOKE ALL ON FUNCTION ingestion_claim_job(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingestion_claim_job(integer) TO doclens_worker;

-- 5. Finding versions to re-embed ---------------------------------------------------------
-- The queue role may now also read version and document identity plus embedding provenance
-- across owners (never filenames, bytes, text or conversations), and insert or remove
-- re-embedding jobs. Only through the function below: the worker gets EXECUTE, nothing more.
GRANT SELECT (id, owner_id, document_id, status, embedding_model, embedding_dimensions) ON document_versions TO doclens_queue;
GRANT SELECT (id, active_version_id) ON documents TO doclens_queue;
GRANT INSERT (owner_id, document_id, version_id, kind, target_model, target_dimensions) ON ingestion_jobs TO doclens_queue;
GRANT DELETE ON ingestion_jobs TO doclens_queue;
CREATE POLICY document_versions_queue_reembed ON document_versions FOR SELECT TO doclens_queue USING (true);
CREATE POLICY documents_queue_reembed ON documents FOR SELECT TO doclens_queue USING (true);

-- Queues re-embedding for up to p_limit active, ready versions recorded with a different model
-- or length than (p_model, p_dimensions) and without a job. Failed re-embedding jobs requested
-- for another configuration are removed first, so a corrected configuration retries them;
-- failed jobs for the current configuration stay (no retry loop on a persistent error).
-- Returns the number of jobs queued.
CREATE FUNCTION ingestion_enqueue_reembed(p_model text, p_dimensions integer, p_limit integer)
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  queued integer;
BEGIN
  IF p_model IS NULL OR p_model = '' OR p_dimensions IS NULL OR p_dimensions NOT BETWEEN 1 AND 16000
     OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'invalid re-embedding request' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.ingestion_jobs j
  WHERE j.kind = 'reembed' AND j.status = 'failed'
    AND (j.target_model <> p_model OR j.target_dimensions <> p_dimensions);
  INSERT INTO public.ingestion_jobs (owner_id, document_id, version_id, kind, target_model, target_dimensions)
  SELECT v.owner_id, v.document_id, v.id, 'reembed', p_model, p_dimensions
  FROM public.document_versions v
  JOIN public.documents d ON d.active_version_id = v.id
  WHERE v.status = 'ready'
    AND (v.embedding_model IS DISTINCT FROM p_model OR v.embedding_dimensions IS DISTINCT FROM p_dimensions)
    AND NOT EXISTS (SELECT 1 FROM public.ingestion_jobs j WHERE j.version_id = v.id)
  LIMIT p_limit
  ON CONFLICT (version_id) DO NOTHING;
  GET DIAGNOSTICS queued = ROW_COUNT;
  RETURN queued;
END
$$;

ALTER FUNCTION ingestion_enqueue_reembed(text, integer, integer) OWNER TO doclens_queue;
REVOKE ALL ON FUNCTION ingestion_enqueue_reembed(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingestion_enqueue_reembed(text, integer, integer) TO doclens_worker;

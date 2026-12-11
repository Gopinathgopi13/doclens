-- DocLens database security (docs/03, docs/06). Hand-written; Prisma does not model roles,
-- grants, policies or functions and ignores them when diffing.
--
-- Roles (cluster-wide, created NOLOGIN; the migrate step sets LOGIN + passwords from env):
--   doclens_app     API runtime. Owner-scoped access to document/conversation data through
--                   RLS. No direct access to users/sessions: only via the auth_* functions.
--   doclens_worker  Ingestion worker (Phase 4). Owner-scoped like the API, narrower grants,
--                   no access to users/sessions or message content writes.
--   doclens_auth    NOLOGIN. Owns the SECURITY DEFINER auth_* functions and may touch only
--                   users and sessions, so auth code paths can never read documents.
-- None of them is superuser, owns tables or has BYPASSRLS. Tables stay owned by the
-- migration role.

-- 1. Roles ------------------------------------------------------------------------------
DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['doclens_app', 'doclens_worker', 'doclens_auth'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', role_name);
    END IF;
    -- Re-assert restrictions even if the role pre-existed.
    EXECUTE format(
      'ALTER ROLE %I NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT',
      role_name
    );
  END LOOP;
  -- The auth role is only ever used as a function owner.
  ALTER ROLE doclens_auth NOLOGIN;
END $$;

-- 2. Database and schema privileges -----------------------------------------------------
DO $$
BEGIN
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO doclens_app, doclens_worker', current_database());
END $$;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO doclens_app, doclens_worker, doclens_auth;
-- Functions are executable by PUBLIC by default. This removes that global default for every
-- function the migration role creates from now on, so EXECUTE must be granted explicitly.
-- (A per-schema `ALTER DEFAULT PRIVILEGES IN SCHEMA ...` cannot revoke the global default.)
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- 3. Owner context ----------------------------------------------------------------------
-- The API/worker set app.current_owner_id with set_config(..., true), i.e. transaction-local,
-- so it resets on COMMIT/ROLLBACK and cannot leak to the next user of a pooled connection.
-- Unset (NULL) or reset ('') both yield NULL, and `owner_id = NULL` is never true: default deny.
CREATE FUNCTION app_current_owner() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
AS $$ SELECT nullif(current_setting('app.current_owner_id', true), '')::uuid $$;

REVOKE ALL ON FUNCTION app_current_owner() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_current_owner() TO doclens_app, doclens_worker;

-- 4. Row-level security on every owner-scoped table ---------------------------------------
DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'documents', 'document_versions', 'document_chunks', 'ingestion_jobs', 'conversations',
    'conversation_documents', 'messages', 'message_sources', 'message_citations'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY %I ON %I AS PERMISSIVE FOR ALL TO doclens_app, doclens_worker
         USING (owner_id = app_current_owner())
         WITH CHECK (owner_id = app_current_owner())',
      table_name || '_owner_isolation', table_name
    );
  END LOOP;
END $$;

-- users and sessions: RLS on, and the only policy is for the auth function owner. Runtime
-- roles have no table privileges at all, so even a missing policy could not expose them.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY users_auth_functions ON users FOR ALL TO doclens_auth USING (true) WITH CHECK (true);
CREATE POLICY sessions_auth_functions ON sessions FOR ALL TO doclens_auth USING (true) WITH CHECK (true);

-- 5. Table privileges -------------------------------------------------------------------
-- UPDATE is granted per column: ids, owner_id and content columns are immutable.
GRANT SELECT, INSERT ON users TO doclens_auth;
GRANT SELECT, INSERT, DELETE ON sessions TO doclens_auth;

GRANT SELECT, INSERT, DELETE ON documents TO doclens_app;
GRANT UPDATE (title, active_version_id, pending_version_id, updated_at) ON documents TO doclens_app;
GRANT SELECT, INSERT, DELETE ON document_versions TO doclens_app;
GRANT UPDATE (original_bytes, status, page_count, warnings, error_code) ON document_versions TO doclens_app;
GRANT SELECT ON document_chunks TO doclens_app;
GRANT SELECT, INSERT, DELETE ON ingestion_jobs TO doclens_app;
GRANT UPDATE (status, attempts, run_after, error_code, lease_token, lease_until, updated_at) ON ingestion_jobs TO doclens_app;
GRANT SELECT, INSERT, DELETE ON conversations TO doclens_app;
GRANT UPDATE (title, updated_at) ON conversations TO doclens_app;
GRANT SELECT, INSERT, DELETE ON conversation_documents TO doclens_app;
GRANT SELECT, INSERT, DELETE ON messages TO doclens_app;
GRANT SELECT, INSERT, DELETE ON message_sources TO doclens_app;
GRANT SELECT, INSERT, DELETE ON message_citations TO doclens_app;

-- Worker strategy (jobs land in Phase 4): it publishes versions and invalidates dependent
-- conversations inside one owner-scoped transaction. Cross-owner job claiming will go through
-- a narrow SECURITY DEFINER function that returns only job identity and owner id; the worker
-- then sets app.current_owner_id for that owner. Until then it sees nothing.
GRANT SELECT ON documents TO doclens_worker;
GRANT UPDATE (active_version_id, pending_version_id, updated_at) ON documents TO doclens_worker;
GRANT SELECT ON document_versions TO doclens_worker;
GRANT UPDATE (original_bytes, status, page_count, warnings, error_code) ON document_versions TO doclens_worker;
GRANT SELECT, INSERT, DELETE ON document_chunks TO doclens_worker;
GRANT SELECT, DELETE ON ingestion_jobs TO doclens_worker;
GRANT UPDATE (status, attempts, run_after, error_code, lease_token, lease_until, updated_at) ON ingestion_jobs TO doclens_worker;
GRANT SELECT ON conversation_documents TO doclens_worker;
GRANT SELECT, DELETE ON conversations TO doclens_worker;
GRANT SELECT ON message_sources TO doclens_worker;

-- 6. Authentication functions -----------------------------------------------------------
-- SECURITY DEFINER, owned by doclens_auth, fixed search_path, fully qualified names. The API
-- can execute them but cannot touch users/sessions otherwise. They intentionally expose the
-- password hash to the API (Argon2 verification happens in the application).

CREATE FUNCTION auth_create_user(p_email text, p_password_hash text)
  RETURNS TABLE (id uuid, email text, created_at timestamptz)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  -- ON CONFLICT makes concurrent registrations of one email race-free: exactly one insert
  -- wins, the others return no row.
  INSERT INTO public.users (email, password_hash)
  VALUES (p_email, p_password_hash)
  ON CONFLICT (email) DO NOTHING
  RETURNING users.id, users.email, users.created_at
$$;

CREATE FUNCTION auth_find_credentials(p_email text)
  RETURNS TABLE (id uuid, email text, password_hash text, created_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id, u.email, u.password_hash, u.created_at FROM public.users u WHERE u.email = p_email
$$;

CREATE FUNCTION auth_create_session(p_user_id uuid, p_token_hash bytea, p_ttl_seconds integer)
  RETURNS timestamptz
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_expires_at timestamptz;
BEGIN
  IF p_ttl_seconds IS NULL OR p_ttl_seconds NOT BETWEEN 60 AND 2592000 THEN
    RAISE EXCEPTION 'session ttl out of range' USING ERRCODE = '22023';
  END IF;
  -- Opportunistic, bounded cleanup of expired sessions of any user, so rows of users who
  -- never return do not accumulate. The batch limit keeps every login cheap.
  DELETE FROM public.sessions s
  WHERE s.id IN (
    SELECT e.id FROM public.sessions e WHERE e.expires_at <= now() LIMIT 1000
  );
  INSERT INTO public.sessions (user_id, token_hash, expires_at)
  VALUES (p_user_id, p_token_hash, now() + make_interval(secs => p_ttl_seconds))
  RETURNING expires_at INTO v_expires_at;
  RETURN v_expires_at;
END
$$;

CREATE FUNCTION auth_resolve_session(p_token_hash bytea)
  RETURNS TABLE (user_id uuid, email text, created_at timestamptz, expires_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id, u.email, u.created_at, s.expires_at
  FROM public.sessions s
  JOIN public.users u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash AND s.expires_at > now()
$$;

CREATE FUNCTION auth_delete_session(p_token_hash bytea)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
  DELETE FROM public.sessions s WHERE s.token_hash = p_token_hash
$$;

DO $$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'auth_create_user(text, text)',
    'auth_find_credentials(text)',
    'auth_create_session(uuid, bytea, integer)',
    'auth_resolve_session(bytea)',
    'auth_delete_session(bytea)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO doclens_auth', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO doclens_app', fn);
  END LOOP;
END $$;

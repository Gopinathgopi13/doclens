import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createOwnedGraph, createUser, poolFor, ZERO_VECTOR } from '../test/db-helpers.js';

const API_DIR = fileURLToPath(new URL('../..', import.meta.url));
const FOREIGN_KEY_VIOLATION = '23503';

let admin: pg.Pool;
let app: pg.Pool;

beforeAll(() => {
  admin = poolFor('migration', 2);
  app = poolFor('app');
});

afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

function prisma(args: string[]) {
  const cli = createRequire(import.meta.url).resolve('prisma/build/index.js');
  return execFileSync(process.execPath, [cli, ...args], {
    cwd: API_DIR,
    env: { ...process.env, MIGRATION_DATABASE_URL: inject('migrationDatabaseUrl') },
    encoding: 'utf8',
    stdio: 'pipe',
  });
}

describe('fresh migration', () => {
  it('re-running migrate deploy is a no-op', () => {
    expect(prisma(['migrate', 'deploy'])).toMatch(/No pending migrations/);
  });

  it('matches schema.prisma exactly (no drift between migrations and the Prisma schema)', () => {
    // --exit-code: 0 = empty diff, 2 = differences (execFileSync throws on non-zero).
    expect(() =>
      prisma([
        'migrate',
        'diff',
        '--from-config-datasource',
        '--to-schema',
        'prisma/schema.prisma',
        '--exit-code',
      ]),
    ).not.toThrow();
  });

  it('stores embeddings of any width and a generated full-text column', async () => {
    const { rows } = await admin.query<{ column_name: string; type: string; generated: string }>(
      `SELECT a.attname AS column_name, format_type(a.atttypid, a.atttypmod) AS type,
              a.attgenerated AS generated
       FROM pg_attribute a WHERE a.attrelid = 'document_chunks'::regclass
         AND a.attname IN ('embedding', 'search_tsv') ORDER BY a.attname`,
    );
    expect(rows).toEqual([
      { column_name: 'embedding', type: 'vector', generated: '' },
      { column_name: 'search_tsv', type: 'tsvector', generated: 's' },
    ]);
  });

  it('supports full-text search and cosine distance over chunks', async () => {
    const owner = await createUser(app);
    const graph = await createOwnedGraph(admin, owner);
    const { rows } = await admin.query<{ id: string; distance: number }>(
      `SELECT id, (embedding <=> $2::vector)::float8 AS distance FROM document_chunks
       WHERE owner_id = $1 AND search_tsv @@ plainto_tsquery('english', 'inpatient expenses')`,
      [owner, `[1,${ZERO_VECTOR.slice(3)}`],
    );
    expect(rows.map((r) => r.id)).toEqual([graph.chunkId]);
  });

  it('requires a ready version to record its embedding model and a valid length', async () => {
    const owner = await createUser(app);
    const graph = await createOwnedGraph(admin, owner);
    for (const [model, dimensions] of [
      [null, 1536],
      ['fixture-model', null],
      ['fixture-model', 0],
      ['fixture-model', 16_001],
    ] as const) {
      await expect(
        admin.query(
          'UPDATE document_versions SET embedding_model = $2, embedding_dimensions = $3 WHERE id = $1',
          [graph.versionId, model, dimensions],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    }
  });

  it('enforces normalized emails at the database level', async () => {
    await expect(
      admin.query(
        "INSERT INTO users (email, password_hash) VALUES ('Upper@Example.test', '$argon2id$x')",
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

describe('migration role requirements', () => {
  it('refuses to migrate as a non-superuser, with a clear message', async () => {
    const database = 'doclens_it_nonsuper';
    const role = 'doclens_it_nonsuper_owner';
    const password = randomBytes(16).toString('hex');
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER PASSWORD '${password}'`);
    await admin.query(`CREATE DATABASE ${database} OWNER ${role}`);
    try {
      const url = new URL(inject('migrationDatabaseUrl'));
      url.pathname = `/${database}`;
      url.username = role;
      url.password = password;
      const cli = createRequire(import.meta.url).resolve('prisma/build/index.js');
      let output = '';
      try {
        execFileSync(process.execPath, [cli, 'migrate', 'deploy'], {
          cwd: API_DIR,
          env: { ...process.env, MIGRATION_DATABASE_URL: url.toString() },
          encoding: 'utf8',
          stdio: 'pipe',
        });
      } catch (error) {
        const { stdout = '', stderr = '' } = error as { stdout?: string; stderr?: string };
        output = `${stdout}${stderr}`;
      }
      expect(output).toMatch(/DocLens migrations must run as a superuser/);
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await admin.query(`DROP ROLE IF EXISTS ${role}`);
    }
  });
});

describe('composite ownership foreign keys (checked even without RLS)', () => {
  it('a version cannot belong to another owner’s document', async () => {
    const [a, b] = [await createUser(app), await createUser(app)];
    const graphA = await createOwnedGraph(admin, a);
    await expect(
      admin.query(
        `INSERT INTO document_versions (owner_id, document_id, version_no, filename, sha256, mime, byte_size)
         VALUES ($1, $2, 2, 'x.pdf', $3, 'application/pdf', 1)`,
        [b, graphA.documentId, randomBytes(32)],
      ),
    ).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });
  });

  it('active and pending pointers must reference a version of the same document and owner', async () => {
    const owner = await createUser(app);
    const one = await createOwnedGraph(admin, owner);
    const two = await createOwnedGraph(admin, owner);
    for (const column of ['active_version_id', 'pending_version_id']) {
      await expect(
        admin.query(`UPDATE documents SET ${column} = $1 WHERE id = $2`, [
          two.versionId,
          one.documentId,
        ]),
      ).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });
    }
    const other = await createOwnedGraph(admin, await createUser(app));
    await expect(
      admin.query('UPDATE documents SET active_version_id = $1 WHERE id = $2', [
        other.versionId,
        one.documentId,
      ]),
    ).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });
  });

  it('a message source cannot reference another owner’s chunk', async () => {
    const [a, b] = [await createUser(app), await createUser(app)];
    const graphA = await createOwnedGraph(admin, a);
    const graphB = await createOwnedGraph(admin, b);
    await expect(
      admin.query(
        'INSERT INTO message_sources (owner_id, message_id, version_id, chunk_id) VALUES ($1, $2, $3, $4)',
        [b, graphB.messageId, graphA.versionId, graphA.chunkId],
      ),
    ).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });
  });

  it('a citation must point at one of the message’s recorded sources', async () => {
    const owner = await createUser(app);
    const graph = await createOwnedGraph(admin, owner);
    const other = await createOwnedGraph(admin, owner);
    await expect(
      admin.query(
        "INSERT INTO message_citations (owner_id, message_id, chunk_id, ordinal, quote) VALUES ($1, $2, $3, 2, 'x')",
        [owner, graph.messageId, other.chunkId],
      ),
    ).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });
  });
});

describe('deletion behaviour', () => {
  it('a document with dependent conversations cannot be deleted until they are invalidated', async () => {
    const owner = await createUser(app);
    const graph = await createOwnedGraph(admin, owner);
    await expect(
      admin.query('DELETE FROM documents WHERE id = $1', [graph.documentId]),
    ).rejects.toMatchObject({
      code: FOREIGN_KEY_VIOLATION,
    });

    await admin.query('DELETE FROM conversations WHERE id = $1', [graph.conversationId]);
    await admin.query('DELETE FROM documents WHERE id = $1', [graph.documentId]);
    for (const table of [
      'document_versions',
      'document_chunks',
      'ingestion_jobs',
      'messages',
      'message_sources',
      'message_citations',
    ]) {
      const { rowCount } = await admin.query(`SELECT 1 FROM ${table} WHERE owner_id = $1`, [owner]);
      expect(rowCount, table).toBe(0);
    }
  });

  it('chunks referenced by stored answers cannot be removed on their own', async () => {
    const owner = await createUser(app);
    const graph = await createOwnedGraph(admin, owner);
    await expect(
      admin.query('DELETE FROM document_chunks WHERE id = $1', [graph.chunkId]),
    ).rejects.toMatchObject({
      code: FOREIGN_KEY_VIOLATION,
    });
  });

  it('deleting a user removes all of their data and sessions', async () => {
    const owner = await createUser(app);
    await createOwnedGraph(admin, owner);
    await admin.query('DELETE FROM users WHERE id = $1', [owner]);
    for (const table of [
      'documents',
      'document_versions',
      'document_chunks',
      'conversations',
      'messages',
    ]) {
      const { rowCount } = await admin.query(`SELECT 1 FROM ${table} WHERE owner_id = $1`, [owner]);
      expect(rowCount, table).toBe(0);
    }
  });
});

describe('database roles and privileges', () => {
  it('runtime roles are not superuser, cannot bypass RLS and own nothing', async () => {
    const { rows } = await admin.query<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreaterole: boolean;
      rolcreatedb: boolean;
      rolcanlogin: boolean;
      owned: number;
    }>(
      `SELECT r.rolname, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb, r.rolcanlogin,
              (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid) AS owned
       FROM pg_roles r WHERE r.rolname LIKE 'doclens\\_%' ORDER BY r.rolname`,
    );
    expect(rows).toEqual([
      {
        rolname: 'doclens_app',
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolcanlogin: true,
        owned: 0,
      },
      {
        rolname: 'doclens_auth',
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolcanlogin: false,
        owned: 0,
      },
      {
        rolname: 'doclens_queue',
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolcanlogin: false,
        owned: 0,
      },
      {
        rolname: 'doclens_worker',
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolcanlogin: true,
        owned: 0,
      },
    ]);
  });

  it('the API really connects as doclens_app', async () => {
    const { rows } = await app.query<{ user: string; superuser: string }>(
      "SELECT current_user AS user, current_setting('is_superuser') AS superuser",
    );
    expect(rows[0]).toEqual({ user: 'doclens_app', superuser: 'off' });
  });

  it('every table has RLS enabled and forced', async () => {
    const { rows } = await admin.query<{ relname: string; rls: boolean; forced: boolean }>(
      `SELECT relname, relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname <> '_prisma_migrations'`,
    );
    expect(rows.length).toBe(12);
    expect(rows.filter((r) => !r.rls || !r.forced)).toEqual([]);
  });

  it('auth functions are SECURITY DEFINER with a pinned search_path and owned by doclens_auth', async () => {
    const { rows } = await admin.query<{
      proname: string;
      owner: string;
      definer: boolean;
      config: string[] | null;
    }>(
      `SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer, p.proconfig AS config
       FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'auth\\_%'`,
    );
    expect(rows).toHaveLength(5);
    for (const fn of rows) {
      expect(fn.owner).toBe('doclens_auth');
      expect(fn.definer).toBe(true);
      expect(fn.config).toContain('search_path=pg_catalog, pg_temp');
    }
  });

  it('auth functions are executable only by doclens_app and contain no dynamic SQL', async () => {
    const { rows } = await admin.query<{
      proname: string;
      app: boolean;
      worker: boolean;
      public_acl: boolean;
      src: string;
    }>(
      `SELECT p.proname,
              has_function_privilege('doclens_app', p.oid, 'EXECUTE') AS app,
              has_function_privilege('doclens_worker', p.oid, 'EXECUTE') AS worker,
              coalesce(array_to_string(p.proacl, ',') ~ '(^|,)=X', false) AS public_acl,
              p.prosrc AS src
       FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'auth\\_%'`,
    );
    for (const fn of rows) {
      expect(fn, fn.proname).toMatchObject({ app: true, worker: false, public_acl: false });
      // Static SQL only: no EXECUTE/format-built statements, every table schema-qualified.
      expect(fn.src).not.toMatch(/\bexecute\b|\bformat\s*\(/i);
      expect(fn.src).not.toMatch(/\b(from|into|join|update)\s+(users|sessions)\b/i);
    }
  });

  it('functions created by later migrations are not executable by runtime roles by default', async () => {
    // Simulates a future migration (same migration role) that forgets an explicit REVOKE.
    await admin.query(
      'CREATE FUNCTION public.future_helper() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
    );
    try {
      const { rows } = await admin.query<{ app: boolean; worker: boolean }>(
        `SELECT has_function_privilege('doclens_app', 'public.future_helper()', 'EXECUTE') AS app,
                has_function_privilege('doclens_worker', 'public.future_helper()', 'EXECUTE') AS worker`,
      );
      expect(rows[0]).toEqual({ app: false, worker: false });
      await expect(app.query('SELECT public.future_helper()')).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await admin.query('DROP FUNCTION public.future_helper()');
    }
  });

  it('the auth function owner cannot read document data', async () => {
    const { rows } = await admin.query<{ allowed: boolean }>(
      "SELECT has_table_privilege('doclens_auth', 'documents', 'SELECT') AS allowed",
    );
    expect(rows[0]?.allowed).toBe(false);
  });
});
